#!/usr/bin/env node
// Sign the release notice that deployments check once a day.
//
//   node scripts/release-sign.mjs [folder-with-the-private-keys]
//
// Run scripts/release-build.mjs first. This then writes
// site/releases/latest.json for the version in package.json, signed
// twice: with Ed25519 and with ML-DSA-65. A deployment needs both to be good.
// The private keys are PEM files named release-signing-key.pem (Ed25519) and
// release-signing-key-ml-dsa-65.pem. They are never kept in the repository:
// pass their folder, or set VESTAPILOT_RELEASE_KEYS, or keep them in
// .secrets/ (ignored by git). Needs Node 24.7 or later for ML-DSA.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = join(dirname(new URL(import.meta.url).pathname), '..');
const keyDir = process.argv[2] ?? process.env.VESTAPILOT_RELEASE_KEYS ?? join(root, '.secrets');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const source = readFileSync(join(root, 'src', 'release.ts'), 'utf8');
if (!source.includes(`VERSION = '${version}'`)) {
  console.error(`package.json says ${version} but src/release.ts does not. Make them match first.`);
  process.exit(1);
}

function readKey(file, type) {
  const keyPath = join(keyDir, file);
  let key;
  try {
    key = createPrivateKey(readFileSync(keyPath));
  } catch {
    console.error(`Could not read a private key at ${keyPath}.`);
    process.exit(1);
  }
  if (key.asymmetricKeyType !== type) {
    console.error(`${keyPath} is not the ${type} key.`);
    process.exit(1);
  }
  return key;
}
const ed25519 = readKey('release-signing-key.pem', 'ed25519');
const mlDsa65 = readKey('release-signing-key-ml-dsa-65.pem', 'ml-dsa-65');

// The file a deployment installs this version from. Its SHA-256 goes into the
// signed text, so the signatures cover the file as well.
const bundleName = `vestapilot-${version}.json`;
let bundleBytes;
try {
  bundleBytes = readFileSync(join(root, 'site', 'releases', bundleName));
} catch {
  console.error(`site/releases/${bundleName} is missing. Run scripts/release-build.mjs first.`);
  process.exit(1);
}

const manifest = JSON.stringify({
  version,
  published: new Date().toISOString().slice(0, 10),
  url: 'https://github.com/mattbaylisFL/vestapilot/blob/main/docs/deploy.md#afterwards',
  bundle: {
    url: `https://vestapilot.com/releases/${bundleName}`,
    sha256: createHash('sha256').update(bundleBytes).digest('hex'),
    size: bundleBytes.length,
  },
});
const message = Buffer.from(manifest);
const signatures = {
  ed25519: sign(null, message, ed25519).toString('base64'),
  'ml-dsa-65': sign(null, message, mlDsa65).toString('base64'),
};
const out = join(root, 'site', 'releases', 'latest.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify({ manifest, signatures }, null, 2)}\n`);
console.log(`Signed release notice for ${version} written to site/releases/latest.json`);
