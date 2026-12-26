/**
 * The release bundle: one JSON file holding everything a deployment needs to
 * replace itself with a newer version. It is fetched from the address named
 * in a signed release notice and only used when its SHA-256 matches the one
 * in that notice, so the two signatures on the notice cover the bundle too.
 *
 * This module is pure: it checks and describes a bundle, and works out what
 * to send to Cloudflare. `cloudflare.ts` does the sending.
 */

/** The only bundle format this version understands. */
export const BUNDLE_FORMAT = 1;
/** No bundle may be larger than this. */
export const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;

export interface BundleFile {
  /** Starts with "/", for example "/skill.md". */
  path: string;
  contentType: string;
  /** Exactly one of these: text for text files, base64 for anything else. */
  text?: string;
  base64?: string;
}

export interface MigrationStep {
  tag: string;
  [directive: string]: unknown;
}

export interface Binding {
  type: string;
  name: string;
  [detail: string]: unknown;
}

export interface ReleaseBundle {
  format: number;
  version: string;
  compatibilityDate: string;
  compatibilityFlags: string[];
  /** The Worker itself: one module. */
  module: { name: string; text: string };
  assets: { config: Record<string, unknown>; files: BundleFile[] };
  /** Bindings the code needs that are not variables. */
  bindings: Binding[];
  /** Variables and the values a fresh install gets. An owner's own values win. */
  vars: Record<string, string>;
  /** Every Durable Object migration so far, oldest first. */
  migrations: MigrationStep[];
}

const VERSION_SHAPE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** Check a parsed bundle. Returns the bundle, or a short reason it was refused. */
export function parseBundle(value: unknown, expectedVersion: string): ReleaseBundle | string {
  if (!isRecord(value)) return 'The update file is not in the expected form.';
  if (value['format'] !== BUNDLE_FORMAT) return 'This update needs a newer way of updating. Update by hand once.';
  if (typeof value['version'] !== 'string' || !VERSION_SHAPE.test(value['version'])) return 'The update file has no version.';
  if (value['version'] !== expectedVersion) return 'The update file is for a different version than the notice.';
  if (typeof value['compatibilityDate'] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value['compatibilityDate'])) {
    return 'The update file is missing its settings.';
  }
  if (!isStrings(value['compatibilityFlags'])) return 'The update file is missing its settings.';

  const module = value['module'];
  if (!isRecord(module) || typeof module['name'] !== 'string' || typeof module['text'] !== 'string') {
    return 'The update file has no program in it.';
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(module['name']) || module['text'].length === 0) return 'The update file has no program in it.';

  const assets = value['assets'];
  if (!isRecord(assets) || !isRecord(assets['config']) || !Array.isArray(assets['files'])) return 'The update file has no pages in it.';
  const seen = new Set<string>();
  for (const file of assets['files']) {
    if (!isRecord(file) || typeof file['path'] !== 'string' || typeof file['contentType'] !== 'string') {
      return 'The update file has a page that cannot be read.';
    }
    const hasText = typeof file['text'] === 'string';
    const hasBase64 = typeof file['base64'] === 'string';
    if (hasText === hasBase64) return 'The update file has a page that cannot be read.';
    if (!/^\/[A-Za-z0-9._\/-]{1,200}$/.test(file['path']) || file['path'].includes('..') || seen.has(file['path'])) {
      return 'The update file has a page with a bad name.';
    }
    seen.add(file['path']);
  }

  const bindings = value['bindings'];
  if (!Array.isArray(bindings) || !bindings.every((b) => isRecord(b) && typeof b['type'] === 'string' && typeof b['name'] === 'string')) {
    return 'The update file is missing its settings.';
  }
  // Variables and secrets are the owner's. A bundle may not set either here.
  if (bindings.some((b) => ['plain_text', 'secret_text', 'secret_key', 'json'].includes(String((b as Binding).type)))) {
    return 'The update file tries to set something only the owner may set.';
  }

  const vars = value['vars'];
  if (!isRecord(vars) || !Object.values(vars).every((v) => typeof v === 'string')) return 'The update file is missing its settings.';

  const migrations = value['migrations'];
  if (!Array.isArray(migrations) || !migrations.every((m) => isRecord(m) && typeof m['tag'] === 'string' && m['tag'].length > 0)) {
    return 'The update file is missing its settings.';
  }

  return value as unknown as ReleaseBundle;
}

/**
 * The `migrations` part of an upload, given the tag Cloudflare says is
 * deployed now. Null means there is nothing to migrate. A string is a reason
 * the update cannot go ahead.
 *
 * When the tag could not be read, nothing is sent. A running deployment
 * already has its storage, so the usual case is that nothing is owed; and if
 * something is, Cloudflare refuses the upload and nothing changes.
 */
export function migrationsFor(bundle: ReleaseBundle, deployedTag: string | undefined): Record<string, unknown> | null | string {
  const steps = bundle.migrations;
  if (steps.length === 0) return null;
  const last = steps[steps.length - 1] as MigrationStep;
  if (deployedTag === undefined || deployedTag === last.tag) return null;
  const at = deployedTag === '' ? -1 : steps.findIndex((s) => s.tag === deployedTag);
  if (at === -1 && deployedTag !== '') {
    return 'This deployment has storage changes the update does not know about. Update by hand.';
  }
  const pending = steps.slice(at + 1).map(({ tag: _tag, ...directives }) => directives);
  return {
    new_tag: last.tag,
    ...(at >= 0 ? { old_tag: (steps[at] as MigrationStep).tag } : {}),
    steps: pending,
  };
}

/**
 * The bindings to send: what the bundle needs, then every variable. A value
 * the owner already has is kept, a variable new in this version gets its
 * default, and a variable only the owner knows about is kept too. Secrets
 * are never sent: the upload asks Cloudflare to keep the ones it has.
 */
export function bindingsFor(bundle: ReleaseBundle, deployed: Binding[]): Binding[] {
  const current = new Map<string, string>();
  for (const b of deployed) {
    if (b.type === 'plain_text' && typeof b['text'] === 'string') current.set(b.name, b['text']);
  }
  const taken = new Set(bundle.bindings.map((b) => b.name));
  // A name that is a secret today stays a secret.
  for (const b of deployed) if (b.type === 'secret_text' || b.type === 'secret_key') taken.add(b.name);

  const vars: Binding[] = [];
  for (const [name, fallback] of Object.entries(bundle.vars)) {
    if (taken.has(name)) continue;
    vars.push({ type: 'plain_text', name, text: current.get(name) ?? fallback });
    taken.add(name);
  }
  for (const [name, text] of current) {
    if (taken.has(name)) continue;
    vars.push({ type: 'plain_text', name, text });
  }
  return [...bundle.bindings, ...vars];
}

/** The upload's metadata part. */
export function metadataFor(
  bundle: ReleaseBundle,
  deployed: { bindings: Binding[]; migrationTag: string | undefined },
  assetsToken: string,
): Record<string, unknown> | string {
  const migrations = migrationsFor(bundle, deployed.migrationTag);
  if (typeof migrations === 'string') return migrations;
  return {
    main_module: bundle.module.name,
    compatibility_date: bundle.compatibilityDate,
    compatibility_flags: bundle.compatibilityFlags,
    assets: { jwt: assetsToken, config: bundle.assets.config },
    bindings: bindingsFor(bundle, deployed.bindings),
    keep_bindings: ['secret_text', 'secret_key'],
    ...(migrations ? { migrations } : {}),
  };
}
