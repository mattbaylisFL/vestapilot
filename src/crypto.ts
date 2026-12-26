/**
 * Small crypto helpers: token minting, hashing, password derivation.
 *
 * Nothing in this module ever logs, and no caller should put a token or a
 * password into a response body, a tool result or an error message.
 */

/** SHA-256 hex. Tokens are stored and looked up by this, never in the clear. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The PKCE S256 transform: base64url(sha256(verifier)). */
export async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

/**
 * Mint a token with a recognizable prefix.
 *
 * The prefix makes a token easy to spot in a log or a pasted config so it can
 * be revoked, which is the same reason every other provider prefixes theirs.
 * `vpa_` access token, `vpc_` OAuth client and code, `vps_` owner session.
 */
export function mintToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `${prefix}_${bytesToBase64Url(bytes)}`;
}

/** Constant-time string comparison. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface PasswordRecord {
  salt: string;
  hash: string;
  iterations: number;
}

/**
 * How many PBKDF2-HMAC-SHA-256 rounds a new password gets: the figure OWASP
 * recommends for this function.
 */
export const PASSWORD_ROUNDS = 600_000;

/**
 * The most rounds asked for in one call. The Workers runtime has refused
 * larger counts, so the work is done as a chain of calls of this size: each
 * call's output is the next call's input, with the same salt. Guessing a
 * password costs an attacker every round of every call.
 */
const ROUNDS_PER_CALL = 100_000;

export async function hashPassword(password: string, rounds: number = PASSWORD_ROUNDS): Promise<PasswordRecord> {
  const salt = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await derive(password, salt, rounds), iterations: rounds };
}

export async function verifyPassword(password: string, record: PasswordRecord): Promise<boolean> {
  return timingSafeEqual(await derive(password, record.salt, record.iterations), record.hash);
}

/** True for a record made with fewer rounds than a new one would get. */
export function passwordNeedsRehash(record: PasswordRecord): boolean {
  return record.iterations < PASSWORD_ROUNDS;
}

async function derive(password: string, salt: string, rounds: number): Promise<string> {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10_000_000) throw new Error('bad round count');
  const saltBytes = new TextEncoder().encode(salt);
  let secret: Uint8Array = new TextEncoder().encode(password);
  for (let left = rounds; left > 0; left -= ROUNDS_PER_CALL) {
    const material = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: Math.min(left, ROUNDS_PER_CALL) },
      material,
      256,
    );
    secret = new Uint8Array(bits);
  }
  return bytesToBase64Url(secret);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Scrub anything shaped like one of our tokens before it can reach a log. */
export function scrub(text: string): string {
  return text.replace(
    /vp[a-z]?_[A-Za-z0-9_-]{8,}/g,
    (m) => `${m.slice(0, m.indexOf('_'))}_[redacted]`,
  );
}
