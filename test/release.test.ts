import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isNewer, verifyRelease, VERSION, type ReleaseKeys } from '../src/release.js';

const ROOT = join(import.meta.dirname, '..');

type Doc = { manifest: string; signatures: { ed25519: string; 'ml-dsa-65': string } };

function keypair(): { keys: ReleaseKeys; signDoc: (manifest: string) => Doc } {
  const ed = generateKeyPairSync('ed25519');
  const pq = generateKeyPairSync('ml-dsa-65');
  return {
    keys: {
      ed25519: ed.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
      mlDsa65: pq.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    },
    signDoc: (manifest) => ({
      manifest,
      signatures: {
        ed25519: sign(null, Buffer.from(manifest), ed.privateKey).toString('base64'),
        'ml-dsa-65': sign(null, Buffer.from(manifest), pq.privateKey).toString('base64'),
      },
    }),
  };
}

const NOTICE = JSON.stringify({ version: '1.2.3', published: '2026-12-20', url: 'https://example.com/notes' });

describe('release notices', () => {
  it('accepts a notice signed with both expected keys', async () => {
    const k = keypair();
    expect(await verifyRelease(k.signDoc(NOTICE), k.keys)).toEqual({
      version: '1.2.3',
      published: '2026-12-20',
      url: 'https://example.com/notes',
    });
  });

  it('refuses a notice signed with another key', async () => {
    expect(await verifyRelease(keypair().signDoc(NOTICE), keypair().keys)).toBeNull();
  });

  it('needs both signatures: one good signature is not enough', async () => {
    const k = keypair();
    const other = keypair();
    const good = k.signDoc(NOTICE);
    const forged = other.signDoc(NOTICE);
    // Only the Ed25519 signature is ours.
    expect(await verifyRelease({ manifest: NOTICE, signatures: { ...forged.signatures, ed25519: good.signatures.ed25519 } }, k.keys)).toBeNull();
    // Only the ML-DSA-65 signature is ours.
    expect(await verifyRelease({ manifest: NOTICE, signatures: { ...forged.signatures, 'ml-dsa-65': good.signatures['ml-dsa-65'] } }, k.keys)).toBeNull();
    // One is missing altogether.
    expect(await verifyRelease({ manifest: NOTICE, signatures: { ed25519: good.signatures.ed25519 } }, k.keys)).toBeNull();
    expect(await verifyRelease({ manifest: NOTICE, signatures: { 'ml-dsa-65': good.signatures['ml-dsa-65'] } }, k.keys)).toBeNull();
    // The earlier single-signature shape is not accepted.
    expect(await verifyRelease({ manifest: NOTICE, signature: good.signatures.ed25519 }, k.keys)).toBeNull();
  });

  it('refuses a notice changed after signing', async () => {
    const k = keypair();
    const doc = k.signDoc(NOTICE);
    expect(await verifyRelease({ ...doc, manifest: doc.manifest.replace('1.2.3', '9.9.9') }, k.keys)).toBeNull();
  });

  it('refuses a signed notice with a bad version or a link that is not https', async () => {
    const k = keypair();
    expect(await verifyRelease(k.signDoc(JSON.stringify({ version: 'latest', url: 'https://example.com' })), k.keys)).toBeNull();
    expect(await verifyRelease(k.signDoc(JSON.stringify({ version: '1.2.3', url: 'javascript:alert(1)' })), k.keys)).toBeNull();
  });

  it('refuses anything that is not a release document', async () => {
    for (const doc of [null, 'text', 42, {}, { manifest: 1, signatures: 2 }, { manifest: NOTICE, signatures: { ed25519: 'not base64 !!', 'ml-dsa-65': 'not base64 !!' } }]) {
      expect(await verifyRelease(doc)).toBeNull();
    }
  });

  it('compares versions by number, not by text', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('2.0.0', '1.99.99')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('1.0.0', '1.0.1')).toBe(false);
    expect(isNewer('1.0', '0.9.0')).toBe(false);
    expect(isNewer('9.9.9-beta', '1.0.0')).toBe(false);
  });

  it('the published notice is signed with the project keys and matches this version', async () => {
    const published = JSON.parse(readFileSync(join(ROOT, 'site', 'releases', 'latest.json'), 'utf8'));
    const notice = await verifyRelease(published);
    expect(notice).not.toBeNull();
    expect(notice?.version).toBe(VERSION);
    expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version).toBe(VERSION);
  });
});
