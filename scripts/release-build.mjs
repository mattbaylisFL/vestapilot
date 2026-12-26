#!/usr/bin/env node
// Build the file a deployment installs a version from.
//
//   node scripts/release-build.mjs
//
// Writes site/releases/vestapilot-<version>.json: the Worker as one module,
// the static files, and the settings from wrangler.jsonc. Run it before
// scripts/release-sign.mjs, which signs this file's SHA-256 into the notice.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative } from 'node:path';

const root = join(dirname(new URL(import.meta.url).pathname), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// wrangler.jsonc is JSON with whole-line comments.
const config = JSON.parse(
  readFileSync(join(root, 'wrangler.jsonc'), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n'),
);

const out = mkdtempSync(join(tmpdir(), 'vestapilot-build-'));
execFileSync('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', out], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
const built = readdirSync(out).filter((name) => !name.endsWith('.map') && name !== 'README.md');
if (built.length !== 1 || built[0] !== 'index.js') {
  console.error(`Expected one module named index.js from the build, found: ${built.join(', ')}`);
  process.exit(1);
}
const moduleText = readFileSync(join(out, 'index.js'), 'utf8');
rmSync(out, { recursive: true, force: true });

const TYPES = {
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webp': 'image/webp',
};
const TEXT = new Set(['.md', '.svg', '.txt', '.html', '.css', '.json']);
const assetsDir = join(root, config.assets.directory);
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name !== '.DS_Store' && name !== '.assetsignore') {
      const ext = extname(name).toLowerCase();
      if (!TYPES[ext]) {
        console.error(`No content type is known for ${path}. Add one to scripts/release-build.mjs.`);
        process.exit(1);
      }
      const served = `/${relative(assetsDir, path).split('\\').join('/')}`;
      files.push(
        TEXT.has(ext)
          ? { path: served, contentType: TYPES[ext], text: readFileSync(path, 'utf8') }
          : { path: served, contentType: TYPES[ext], base64: readFileSync(path).toString('base64') },
      );
    }
  }
})(assetsDir);

const bundle = {
  format: 1,
  version,
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags ?? [],
  module: { name: 'index.js', text: moduleText },
  assets: { config: { run_worker_first: config.assets.run_worker_first === true }, files },
  bindings: [
    { type: 'assets', name: config.assets.binding },
    ...config.durable_objects.bindings.map((b) => ({ type: 'durable_object_namespace', name: b.name, class_name: b.class_name })),
  ],
  vars: config.vars ?? {},
  migrations: config.migrations ?? [],
};

// Plain ASCII on disk, like every other text file here.
const json = JSON.stringify(bundle).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const target = join(root, 'site', 'releases', `vestapilot-${version}.json`);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${json}\n`);
console.log(`Wrote ${relative(root, target)} (${Buffer.byteLength(json) + 1} bytes). Now run scripts/release-sign.mjs.`);
