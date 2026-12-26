import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyRelease, VERSION } from '../src/release.js';
import { bindingsFor, metadataFor, migrationsFor, parseBundle, type ReleaseBundle } from '../src/update/bundle.js';
import { CLOUDFLARE_API, install, listAccounts, tokenTemplateUrl, type CloudflareAccess } from '../src/update/cloudflare.js';

const ROOT = join(import.meta.dirname, '..');

function bundle(over: Partial<ReleaseBundle> = {}): ReleaseBundle {
  return {
    format: 1,
    version: '1.2.3',
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['some_flag'],
    module: { name: 'index.js', text: 'export default {};' },
    assets: {
      config: { run_worker_first: true },
      files: [
        { path: '/skill.md', contentType: 'text/markdown; charset=utf-8', text: '# hi' },
        { path: '/brand/icon.png', contentType: 'image/png', base64: 'AAEC' },
      ],
    },
    bindings: [
      { type: 'assets', name: 'ASSETS' },
      { type: 'durable_object_namespace', name: 'INSTANCE', class_name: 'Instance' },
    ],
    vars: { ALLOW_SIMULATED_BOARDS: 'false', UPDATE_CHECK: 'true' },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Instance'] }],
    ...over,
  };
}

const OURS = { type: 'durable_object_namespace', name: 'INSTANCE', class_name: 'Instance' };

describe('release bundle', () => {
  it('accepts a well-formed bundle for the version the notice named', () => {
    expect(typeof parseBundle(bundle(), '1.2.3')).toBe('object');
  });

  it('refuses a bundle for another version, another format, or a damaged one', () => {
    expect(typeof parseBundle(bundle(), '1.2.4')).toBe('string');
    expect(typeof parseBundle(bundle({ format: 2 }), '1.2.3')).toBe('string');
    expect(typeof parseBundle(null, '1.2.3')).toBe('string');
    expect(typeof parseBundle({ ...bundle(), module: { name: '../x', text: 'x' } }, '1.2.3')).toBe('string');
    expect(typeof parseBundle(bundle({ assets: { config: {}, files: [{ path: '/../etc', contentType: 'text/plain', text: 'x' }] } }), '1.2.3')).toBe('string');
    expect(typeof parseBundle(bundle({ assets: { config: {}, files: [{ path: '/a', contentType: 'text/plain' }] } }), '1.2.3')).toBe('string');
  });

  it('refuses a bundle that tries to set a variable or a secret as a binding', () => {
    for (const type of ['plain_text', 'secret_text', 'secret_key', 'json']) {
      expect(parseBundle(bundle({ bindings: [{ type, name: 'SETUP_TOKEN', text: 'x' }] }), '1.2.3')).toMatch(/only the owner/);
    }
  });

  it("keeps the owner's variables, adds new ones at their default and never sends a secret", () => {
    const sent = bindingsFor(bundle(), [
      OURS,
      { type: 'plain_text', name: 'ALLOW_SIMULATED_BOARDS', text: 'true' },
      { type: 'plain_text', name: 'VESTABOARD_API_BASE', text: 'https://example.com' },
      { type: 'secret_text', name: 'SETUP_TOKEN' },
      { type: 'secret_text', name: 'UPDATE_CHECK' },
    ]);
    expect(sent).toContainEqual({ type: 'plain_text', name: 'ALLOW_SIMULATED_BOARDS', text: 'true' });
    expect(sent).toContainEqual({ type: 'plain_text', name: 'VESTABOARD_API_BASE', text: 'https://example.com' });
    expect(sent.filter((b) => b.name === 'SETUP_TOKEN')).toEqual([]);
    // A name the owner made a secret is left to Cloudflare to keep.
    expect(sent.filter((b) => b.name === 'UPDATE_CHECK')).toEqual([]);
    expect(sent.filter((b) => b.type === 'secret_text')).toEqual([]);
  });

  it('sends only the migrations the deployment has not had', () => {
    const two = bundle({ migrations: [{ tag: 'v1', new_sqlite_classes: ['Instance'] }, { tag: 'v2', new_sqlite_classes: ['Other'] }] });
    expect(migrationsFor(bundle(), 'v1')).toBeNull();
    expect(migrationsFor(two, 'v1')).toEqual({ new_tag: 'v2', old_tag: 'v1', steps: [{ new_sqlite_classes: ['Other'] }] });
    expect(migrationsFor(two, '')).toEqual({ new_tag: 'v2', steps: [{ new_sqlite_classes: ['Instance'] }, { new_sqlite_classes: ['Other'] }] });
    // Cloudflare refused an upload that re-sent v1 to a deployment already on v1,
    // so a tag that could not be read must never be taken to mean "nothing yet".
    expect(migrationsFor(two, undefined)).toBeNull();
    expect(typeof migrationsFor(two, 'v9')).toBe('string');
  });

  it('asks Cloudflare to keep secrets and attaches the uploaded files', () => {
    const metadata = metadataFor(bundle(), { bindings: [OURS], migrationTag: 'v1' }, 'assets-token') as Record<string, unknown>;
    expect(metadata['keep_bindings']).toEqual(['secret_text', 'secret_key']);
    expect(metadata['assets']).toEqual({ jwt: 'assets-token', config: { run_worker_first: true } });
    expect(metadata['main_module']).toBe('index.js');
    expect(metadata['migrations']).toBeUndefined();
  });

  it('the published bundle is the one the signed notice names, and it parses', async () => {
    const notice = await verifyRelease(JSON.parse(readFileSync(join(ROOT, 'site', 'releases', 'latest.json'), 'utf8')));
    expect(notice?.bundle?.url).toBe(`https://vestapilot.com/releases/vestapilot-${VERSION}.json`);
    const bytes = readFileSync(join(ROOT, 'site', 'releases', `vestapilot-${VERSION}.json`));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(notice?.bundle?.sha256);
    expect(bytes.length).toBe(notice?.bundle?.size);
    const parsed = parseBundle(JSON.parse(bytes.toString('utf8')), VERSION);
    expect(typeof parsed).toBe('object');
    expect((parsed as ReleaseBundle).bindings).toContainEqual(OURS);
  });
});

describe('installing through Cloudflare', () => {
  const access: CloudflareAccess = { token: 'cf-test-token-0123456789', accountId: 'a'.repeat(32), scriptName: 'vestapilot' };
  const base = `${CLOUDFLARE_API}/accounts/${access.accountId}/workers`;
  const ok = (result: unknown): Response => Response.json({ success: true, result });

  // As Cloudflare really answers: the settings carry no migration tag, the latest version does.
  function fake(settings: unknown = { bindings: [OURS, { type: 'plain_text', name: 'UPDATE_CHECK', text: 'false' }] }, latest: unknown = { migration_tag: 'v1' }) {
    const calls: Array<{ method: string; url: string; auth: string | null; body: unknown }> = [];
    const fetcher = async (url: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers);
      calls.push({ method: init.method ?? 'GET', url, auth: headers.get('authorization'), body: init.body });
      if (url === `${base}/scripts/vestapilot/settings`) return ok(settings);
      if (url === `${base}/workers/vestapilot/versions/latest`) return ok(latest);
      if (url === `${base}/scripts/vestapilot/assets-upload-session`) {
        const manifest = (JSON.parse(String(init.body)) as { manifest: Record<string, { hash: string }> }).manifest;
        return ok({ jwt: 'session-jwt', buckets: [Object.values(manifest).map((m) => m.hash)] });
      }
      if (url === `${base}/assets/upload?base64=true`) return ok({ jwt: 'completion-jwt' });
      if (url === `${base}/scripts/vestapilot`) return ok({ id: 'vestapilot' });
      return Response.json({ success: false, errors: [{ message: 'no such route' }] }, { status: 404 });
    };
    return { calls, fetcher };
  }

  it('reads the Worker, uploads the files, then replaces the program', async () => {
    const { calls, fetcher } = fake();
    expect(await install(fetcher, access, bundle())).toEqual({ ok: true, value: null });
    expect(calls.map((c) => `${c.method} ${c.url.replace(base, '')}`)).toEqual([
      'GET /scripts/vestapilot/settings',
      'GET /workers/vestapilot/versions/latest',
      'POST /scripts/vestapilot/assets-upload-session',
      'POST /assets/upload?base64=true',
      'PUT /scripts/vestapilot',
    ]);
    // The file upload is authorized by the session, everything else by the owner's token.
    expect(calls[3]?.auth).toBe('Bearer session-jwt');
    expect(calls[4]?.auth).toBe(`Bearer ${access.token}`);

    const upload = calls[3]?.body as FormData;
    const names = [...upload.keys()];
    expect(names).toHaveLength(2);
    expect(await (upload.get(names[1] as string) as File).text()).toBe('AAEC');

    const put = calls[4]?.body as FormData;
    const metadata = JSON.parse(await (put.get('metadata') as File).text()) as Record<string, unknown>;
    expect(metadata['migrations']).toBeUndefined();
    expect(metadata['assets']).toEqual({ jwt: 'completion-jwt', config: { run_worker_first: true } });
    expect(metadata['bindings']).toContainEqual({ type: 'plain_text', name: 'UPDATE_CHECK', text: 'false' });
    const module = put.get('index.js') as File;
    expect(module.name).toBe('index.js');
    expect(module.type).toBe('application/javascript+module');
    expect(await module.text()).toBe('export default {};');
  });

  it('will not replace a Worker that is not a VestaPilot', async () => {
    const { calls, fetcher } = fake({ bindings: [{ type: 'kv_namespace', name: 'OTHER' }] });
    const result = await install(fetcher, access, bundle());
    expect(result.ok).toBe(false);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('never puts the token in a message', async () => {
    const refused = async (): Promise<Response> => Response.json({ success: false, errors: [{ message: 'Invalid API Token' }] }, { status: 403 });
    const result = await listAccounts(refused, access.token);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(access.token);
    const offline = async (): Promise<Response> => {
      throw new Error(`connect failed for ${access.token}`);
    };
    expect(JSON.stringify(await install(offline, access, bundle()))).not.toContain(access.token);
  });

  it('links to a token form that asks only for permission to edit Workers', () => {
    const url = new URL(tokenTemplateUrl());
    expect(url.origin).toBe('https://dash.cloudflare.com');
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys') ?? '')).toEqual([{ key: 'workers_scripts', type: 'edit' }]);
  });
});
