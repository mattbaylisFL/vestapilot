/**
 * Which version this is, and how it learns that a newer one exists.
 *
 * Once a day a deployment fetches one small public file and checks its
 * signature against the key below. Nothing about the owner, the board or the
 * deployment is sent. Setting UPDATE_CHECK to "false" turns the check off.
 *
 * The signatures are the point: a deployment only believes a release notice
 * that was signed with the project's release keys, wherever the file came
 * from.
 *
 * A notice carries two signatures over the same text and both must be good:
 * Ed25519, which is long established, and ML-DSA-65 (FIPS 204), which is
 * built to hold against a quantum computer. Forging a notice means breaking
 * both. ML-DSA needs the `webcrypto_modern_algorithms` compatibility flag in
 * wrangler.jsonc. Without it nothing verifies and no notice is ever shown.
 */

export const VERSION = '1.0.0';

/** Where the signed release notice is published. */
export const RELEASE_URL = 'https://vestapilot.com/releases/latest.json';

export interface ReleaseKeys {
  /** Ed25519 public key: raw, base64. */
  ed25519: string;
  /** ML-DSA-65 public key: SPKI, base64. */
  mlDsa65: string;
}

/** The project's release verification keys. Public by design. */
export const RELEASE_VERIFY_KEYS: ReleaseKeys = {
  ed25519: 'shlZz0du5ILqVsTkXgOeDTgEnFF4I1lKE0CdtWJpEJ8=', // gitleaks:allow (a public verification key)
  mlDsa65: 'MIIHsjALBglghkgBZQMEAxIDggehAFClu0VebbpaqxUVHu97T47Do2ndYZrhbuaB7z0dUyVtkOjxAGg881j5KkgngqdrqfVx2lY//sZLVuCnw0rd7lhvtRA1WN23JVrvb5IsNJGBEhDwfy7+NSYugSKxvGJTIh7EjhP7Q0mLmkzZDSk6iyulphxFqPRNtaCNpFBBuw0wdlsZ/aCpzGEUDtvZOWySlNZHVTuyeJsnxa9OadSMKOost1w1Qohe+VhpZpCxzbJCJH/XwcgDd5ugZgJaYDb+zTGtfXeBatLKiHGTRgNviG6GkrcbTUvGO6YDYat4QL5ChI7vwHesJi9/rJLZaSIG9zmWfbxEnyre568cLJQa3d96Vx+3adnQUKBuiy6JQlUa6tm4C1tbf76UMT9+UGqkRdhW9oDjvXShyo31GvlXGA8NB4YF0K0PABui6sKqgTef6nqphfKzg/cUXoM/jTKkQIUlakskzqSAl/G82mx0Et6qr/ArdYQ23whjUqQL+M2PG5jp+pmJgSCj/w7YBv+kGuCvu4AlISYN+7f6RZJvw7eztGIXjRN/gNV5+C27SkkfofLv1UkFdh/YH6QTJ66cOm13YjciFTKg8z0ZtO2CxAtEVxS4oUY+n56eY7n3W7mDS+2q5FJfLxpujrONV9b0m1UGB3VpjBGxz7eqc9N/ox4D3aZk8dRMtXQ6WaBibXYIVpzCrA0OOEOyj6ezIqxilkC8sGorEAltY0Ourzo1fBWRqmyEmCeWEeGc0d0yt8KKugoGtpcgfRygSMSpgKDcHEjLKeLmr6++cWugwrbzlKnMejrFGSR0vF6+LXaN+BPIlleG6gjqYEjAUW9jHq4mR4P1zjyyqHbuXgKMKLK9UbzFwfKRpfHT3y3HiwUKFLOxTFdLM0AfHf28C/OGp/XKEM7I0s1HU91bFTNwpEWfBavb2oVsQhQiLm6L617tQe+rLfrwQLI1tH9Muk0bUpjoH4p6rj59xMJTOG4P2FlJYa9WlfJNKI5sK2rsE9UKDus2yKcgTZtotGfu45QCOyTJ3o146rHtoY2RYnZ1Ea2tIIbHlZgQCRtFX4s/IOBrRKniZtS4Aa+GmCon7Q9GRRwm1/oI72Z7Ppz+OFPs/sZ2++StMLgjYMdyRLm/EITqNPzj7g8KZh6tbeBoI0Totus9EFixl3iBLS92egLb2CoYhCr++Ggd0l8Y59l4fkEA7giKcsj7LOstN5S1AVjsiOwJO7ojfGKKQPfg4yHKlXzQsUIsaIrKaMQ+kRt15puPeQ6n2UTsV01ZWVopoPmp37X8ZHi6QvXNq9sYw6FTohn39GhbaGDUBnnThVg+jAdkw0H0ceXyFMRGhbaBdB132vQCCG+nfEM+EiSKH1VMmGkEigFnZbWhIHbTwyyA2HhLtCy0e95opLV8XYaIABZRR2uIKNcXUpHMfhMKMZh44cvUsfGMK7fwtbXMzVapOcXZaAXiKY6mYWy6TfA6htPczZdpbZ9haPzTkpL3fzqyPmsd8B1XbgXhU4qg5erk/+I8+I27WW88loDJNUDiBTM193tTaZlYa4/R9Ll3pwvKGgL2MxTADVh+6UvpoT+lzvtGzgC+UkpLqYGQAXDIWjSh+NHt/+au0thPcx3m0CXHwFc2ZIvuYWlD9Rw3lC9FKQso2kXZVxUGVaLUTM9+7e4S9oMs8o1PwhSFysK2JwSgXlk03KMygElawu8kpNlcqmRnRoO0wwpmnD0GnlXZmOg3ycKFxTSkCOBZmSuk2ceVEuVeG3bNlu8kgM8rnqLOBbP4eSjaBLH1BGuH10uEeAh3KGJIjTHe8GxCP4cVDlv+nDtV7KgerbbbCy52OGEwCfOA433bVClUzHqZ7iptqJRUPyqUQY26f4YecaiKeQsACmZh3LgQEISXhqYq9+LBNV12DkjIXr3qhmwc1YcPwRaFOAkMWVgAccyrzz3Br3HnAhKaCeb2w8hdfxjQtpTx0Q7UOPPiDpX5LbYyWPmZwCxkhOM+nDUkz5wYvIH6faNUsMx3YalF17oygJRPrmS2q7TAp2+xNVosMS8U/33Aq/CPC68MJFz2VvQ1ukIN7CvrRucc3nsSQJEqz7k7yc2EQTua7FtsPuzgvQaiYMrrs9k1UuP233tEQ5XT47DMtNGCa4sInaM7SwYh/zHtYWgn2f0jJMeBoIPuRtKoNXFr3NrWZGFmXUUDQgI07+Mu/K+tW0GWnMIe8rKF4RufgtcJFv1TLS8RdecKCB503pSjnrY5Y20OFZqjeLa6wkd66/+Yi21Tf5S8czLWWuVn5qyPANOVDURBoB9UZJD+BxfPEi5ohkZfToRuS4XsaG5UZDGc7b4HgtIEVmGB2vb9xgUE5ZLh5OghgYmeoapquaiRUKTdecmHMxxjCB04WuXcqDAzkQNv/rxrSoVm33fwt8s+uqgBsB3LJ8i6iI5H/R3Y77bSOdiJ6caxfW+mrKJgmcO0qRSGrZ7qKJhuE+KTaQIZV94id14ahcsQbR3RdY9K8HNBl/EyBTNpk+Piofao7TvGBYj+YrhTbEC73KMbssWKrftf3W537+vkFguIoXWOw4VMg/QxS6LFbEI79qWPxZ7w2eYXElXwCO1mzipwgNMStd2KJCig', // gitleaks:allow (a public verification key)
};

export interface ReleaseNotice {
  version: string;
  /** Where to read about it and how to update. Always https. */
  url: string;
  published?: string;
  /** The file a deployment can install this version from, and its SHA-256. */
  bundle?: { url: string; sha256: string; size: number };
}

const VERSION_SHAPE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

function fromBase64(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** True when `candidate` is a later version than `current`. Malformed input is never newer. */
export function isNewer(candidate: string, current: string): boolean {
  if (!VERSION_SHAPE.test(candidate) || !VERSION_SHAPE.test(current)) return false;
  const a = candidate.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] as number) !== (b[i] as number)) return (a[i] as number) > (b[i] as number);
  }
  return false;
}

/** The bundle named by a notice, if it is named properly. A bad one is dropped, not fatal. */
function readBundleRef(value: unknown): ReleaseNotice['bundle'] | null {
  if (typeof value !== 'object' || value === null) return null;
  const { url, sha256, size } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !url.startsWith('https://') || url.length > 300) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 5 * 1024 * 1024) return null;
  return { url, sha256, size };
}

async function signatureIsGood(
  algorithm: 'Ed25519' | 'ML-DSA-65',
  format: 'raw' | 'spki',
  key: string,
  signature: unknown,
  message: Uint8Array,
): Promise<boolean> {
  if (typeof signature !== 'string' || signature.length > 8192) return false;
  const keyBytes = fromBase64(key);
  const signatureBytes = fromBase64(signature);
  if (!keyBytes || !signatureBytes) return false;
  const imported = await crypto.subtle.importKey(format, keyBytes, { name: algorithm }, false, ['verify']);
  return crypto.subtle.verify({ name: algorithm }, imported, signatureBytes, message);
}

/**
 * Check a fetched release document and return the notice inside it, or null.
 *
 * The document is
 * `{ "manifest": "<json text>", "signatures": { "ed25519": "<base64>", "ml-dsa-65": "<base64>" } }`.
 * Both signatures cover the manifest text exactly as published, so nothing
 * is parsed before both have been verified.
 */
export async function verifyRelease(document: unknown, keys: ReleaseKeys = RELEASE_VERIFY_KEYS): Promise<ReleaseNotice | null> {
  if (typeof document !== 'object' || document === null) return null;
  const { manifest, signatures } = document as { manifest?: unknown; signatures?: unknown };
  if (typeof manifest !== 'string' || manifest.length > 4096) return null;
  if (typeof signatures !== 'object' || signatures === null) return null;
  const given = signatures as Record<string, unknown>;
  try {
    const message = new TextEncoder().encode(manifest);
    if (!(await signatureIsGood('Ed25519', 'raw', keys.ed25519, given['ed25519'], message))) return null;
    if (!(await signatureIsGood('ML-DSA-65', 'spki', keys.mlDsa65, given['ml-dsa-65'], message))) return null;
    const parsed = JSON.parse(manifest) as Record<string, unknown>;
    const { version, url, published } = parsed;
    if (typeof version !== 'string' || !VERSION_SHAPE.test(version)) return null;
    if (typeof url !== 'string' || !url.startsWith('https://') || url.length > 300) return null;
    const bundle = readBundleRef(parsed['bundle']);
    return {
      version,
      url,
      ...(typeof published === 'string' ? { published: published.slice(0, 32) } : {}),
      ...(bundle ? { bundle } : {}),
    };
  } catch {
    return null;
  }
}
