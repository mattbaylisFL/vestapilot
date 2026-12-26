import { pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, PASSWORD_ROUNDS, passwordNeedsRehash, verifyPassword } from '../src/crypto.js';

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

describe('owner password', () => {
  it('stretches a new password with the recommended number of rounds', async () => {
    const record = await hashPassword('correct horse battery');
    expect(PASSWORD_ROUNDS).toBe(600_000);
    expect(record.iterations).toBe(600_000);
    expect(passwordNeedsRehash(record)).toBe(false);
    expect(await verifyPassword('correct horse battery', record)).toBe(true);
    expect(await verifyPassword('correct horse batterx', record)).toBe(false);
  });

  it('is a chain of PBKDF2-HMAC-SHA-256 calls of 100,000 rounds, checked against another implementation', async () => {
    const record = await hashPassword('correct horse battery', 250_000);
    let secret: Uint8Array = Buffer.from('correct horse battery');
    for (const rounds of [100_000, 100_000, 50_000]) secret = pbkdf2Sync(secret, record.salt, rounds, 32, 'sha256');
    expect(record.hash).toBe(b64url(secret));
  });

  it('still accepts a password stored by an earlier version, and says it should be stretched again', async () => {
    const salt = 'c2FsdC1mcm9tLWFuLW9sZC12ZXJzaW9u';
    const old = { salt, hash: b64url(pbkdf2Sync('correct horse battery', salt, 100_000, 32, 'sha256')), iterations: 100_000 };
    expect(await verifyPassword('correct horse battery', old)).toBe(true);
    expect(await verifyPassword('wrong', old)).toBe(false);
    expect(passwordNeedsRehash(old)).toBe(true);
  });

  it('gives the same password a different record each time', async () => {
    const a = await hashPassword('correct horse battery', 1000);
    const b = await hashPassword('correct horse battery', 1000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
  });
});
