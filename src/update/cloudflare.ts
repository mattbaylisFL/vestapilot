/**
 * Replacing this deployment with a newer version, through Cloudflare's API.
 *
 * Every call here uses the token the owner pasted on the owner page. Nothing
 * in this module logs, and no message it returns contains the token.
 */

import { metadataFor, type Binding, type BundleFile, type ReleaseBundle } from './bundle.js';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

export interface CloudflareAccess {
  token: string;
  accountId: string;
  scriptName: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

interface Envelope {
  success?: boolean;
  result?: unknown;
  errors?: Array<{ code?: number; message?: string }>;
}

async function call(fetcher: Fetch, url: string, init: RequestInit, what: string): Promise<Outcome<unknown>> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  } catch {
    return fail(`Could not reach Cloudflare to ${what}. Try again.`);
  }
  let body: Envelope | null = null;
  try {
    body = (await response.json()) as Envelope;
  } catch {
    body = null;
  }
  if (response.ok && body && body.success !== false) return { ok: true, value: body.result };
  if (response.status === 401 || response.status === 403) {
    return fail(`Cloudflare refused the token when asked to ${what}. Make a new token and connect again.`);
  }
  // Cloudflare's own message says what is wrong and never echoes the token.
  const detail = body?.errors?.[0]?.message;
  return fail(`Cloudflare could not ${what} (${response.status}${detail ? `: ${String(detail).slice(0, 160)}` : ''}).`);
}

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** The accounts this token can see. A narrow token may see none. */
export async function listAccounts(fetcher: Fetch, token: string): Promise<Outcome<Array<{ id: string; name: string }>>> {
  const r = await call(fetcher, `${CLOUDFLARE_API}/accounts?per_page=50`, { headers: bearer(token) }, 'list your accounts');
  if (!r.ok) return r;
  const list = Array.isArray(r.value) ? r.value : [];
  return {
    ok: true,
    value: list
      .map((a) => record(a))
      .filter((a) => typeof a['id'] === 'string')
      .map((a) => ({ id: String(a['id']), name: String(a['name'] ?? '') })),
  };
}

export interface Deployed {
  bindings: Binding[];
  migrationTag: string | undefined;
}

/**
 * What Cloudflare has for this Worker now: its bindings, and its storage
 * migration tag. The two come from different places: the settings carry the
 * bindings, and only the latest version carries the tag.
 */
export async function readDeployed(fetcher: Fetch, access: CloudflareAccess): Promise<Outcome<Deployed>> {
  const url = `${CLOUDFLARE_API}/accounts/${access.accountId}/workers/scripts/${access.scriptName}/settings`;
  const r = await call(fetcher, url, { headers: bearer(access.token) }, 'read this Worker');
  if (!r.ok) return r;
  const result = record(r.value);
  const bindings = (Array.isArray(result['bindings']) ? result['bindings'] : [])
    .map((b) => record(b))
    .filter((b) => typeof b['type'] === 'string' && typeof b['name'] === 'string') as Binding[];
  let migrationTag = typeof result['migration_tag'] === 'string' ? result['migration_tag'] : undefined;
  if (migrationTag === undefined) {
    const latest = await call(
      fetcher,
      `${CLOUDFLARE_API}/accounts/${access.accountId}/workers/workers/${access.scriptName}/versions/latest`,
      { headers: bearer(access.token) },
      'read this Worker',
    );
    // Not being able to read it is not fatal: see migrationsFor.
    const tag = latest.ok ? record(latest.value)['migration_tag'] : undefined;
    if (typeof tag === 'string') migrationTag = tag;
  }
  return { ok: true, value: { bindings, migrationTag } };
}

/** True when the Worker Cloudflare describes is a VestaPilot: it has our Durable Object. */
export function looksLikeThisWorker(deployed: Deployed): boolean {
  return deployed.bindings.some((b) => b.type === 'durable_object_namespace' && b.name === 'INSTANCE' && b['class_name'] === 'Instance');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fileBytes(file: BundleFile): Uint8Array {
  if (file.text !== undefined) return new TextEncoder().encode(file.text);
  return Uint8Array.from(atob(file.base64 ?? ''), (c) => c.charCodeAt(0));
}

async function hash32(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** Upload the static files and return the token that attaches them to an upload. */
async function uploadAssets(fetcher: Fetch, access: CloudflareAccess, files: BundleFile[]): Promise<Outcome<string>> {
  const byHash = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const manifest: Record<string, { hash: string; size: number }> = {};
  for (const file of files) {
    const bytes = fileBytes(file);
    const hash = await hash32(bytes);
    manifest[file.path] = { hash, size: bytes.length };
    byHash.set(hash, { bytes, contentType: file.contentType });
  }

  const base = `${CLOUDFLARE_API}/accounts/${access.accountId}/workers`;
  const session = await call(
    fetcher,
    `${base}/scripts/${access.scriptName}/assets-upload-session`,
    { method: 'POST', headers: { ...bearer(access.token), 'content-type': 'application/json' }, body: JSON.stringify({ manifest }) },
    'start the upload',
  );
  if (!session.ok) return session;
  let jwt = record(session.value)['jwt'];
  const buckets = record(session.value)['buckets'];
  if (typeof jwt !== 'string') return fail('Cloudflare did not start the upload.');

  for (const bucket of Array.isArray(buckets) ? buckets : []) {
    const form = new FormData();
    for (const hash of Array.isArray(bucket) ? bucket : []) {
      const file = byHash.get(String(hash));
      if (!file) return fail('Cloudflare asked for a file the update does not have.');
      form.append(String(hash), new File([toBase64(file.bytes)], String(hash), { type: file.contentType }));
    }
    const sent = await call(fetcher, `${base}/assets/upload?base64=true`, { method: 'POST', headers: bearer(jwt as string), body: form }, 'upload the pages');
    if (!sent.ok) return sent;
    const next = record(sent.value)['jwt'];
    if (typeof next === 'string') jwt = next;
  }
  return { ok: true, value: jwt as string };
}

/**
 * Replace the Worker with the bundle. The Durable Object, its storage and the
 * owner's variables and secrets are kept.
 */
export async function install(fetcher: Fetch, access: CloudflareAccess, bundle: ReleaseBundle): Promise<Outcome<null>> {
  const deployed = await readDeployed(fetcher, access);
  if (!deployed.ok) return deployed;
  if (!looksLikeThisWorker(deployed.value)) return fail('The Worker Cloudflare found under that name is not this VestaPilot.');

  const assets = await uploadAssets(fetcher, access, bundle.assets.files);
  if (!assets.ok) return assets;

  const metadata = metadataFor(bundle, deployed.value, assets.value);
  if (typeof metadata === 'string') return fail(metadata);

  const form = new FormData();
  form.append('metadata', new File([JSON.stringify(metadata)], 'metadata.json', { type: 'application/json' }));
  form.append(bundle.module.name, new File([bundle.module.text], bundle.module.name, { type: 'application/javascript+module' }));
  const url = `${CLOUDFLARE_API}/accounts/${access.accountId}/workers/scripts/${access.scriptName}`;
  const put = await call(fetcher, url, { method: 'PUT', headers: bearer(access.token), body: form }, 'install the update');
  return put.ok ? { ok: true, value: null } : put;
}

/** Where the owner makes the token: Cloudflare's form, already filled in. */
export function tokenTemplateUrl(): string {
  const permissions = encodeURIComponent(JSON.stringify([{ key: 'workers_scripts', type: 'edit' }]));
  return `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${permissions}&name=${encodeURIComponent('VestaPilot updates')}`;
}
