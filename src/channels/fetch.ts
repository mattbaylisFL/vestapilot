/**
 * The only network access a channel has.
 *
 * A channel is code someone else may have written, running inside the owner's
 * own deployment. So it gets a narrow door: public https addresses, GET only,
 * a handful of requests per run, a timeout, and a cap on how much it may read.
 */

import type { ChannelResponse } from './define.js';

export const MAX_REQUESTS_PER_RUN = 4;
export const MAX_RESPONSE_BYTES = 512 * 1024;
export const REQUEST_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;

/** Headers a channel may set. Nothing that carries ambient authority. */
const ALLOWED_HEADERS = new Set(['accept', 'accept-language', 'authorization', 'user-agent', 'x-api-key']);

export class ChannelFetchError extends Error {}

/** Why an address may not be fetched, or null when it may. */
export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid address';
  }
  if (url.protocol !== 'https:') return 'only https addresses are allowed';
  if (url.username !== '' || url.password !== '') return 'addresses with credentials are not allowed';
  if (url.port !== '' && url.port !== '443') return 'only the default https port is allowed';

  const host = url.hostname.toLowerCase();
  // An IP literal, v4 or v6: a channel has no business naming one.
  if (/^\d+(\.\d+){3}$/.test(host) || host.includes(':') || host.startsWith('[')) {
    return 'IP addresses are not allowed, use a hostname';
  }
  if (!host.includes('.')) return 'single-label hostnames are not allowed';
  if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet|test|invalid|example)$/.test(host)) {
    return 'that hostname is not on the public internet';
  }
  return null;
}

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Build the `fetch` handed to one channel run. Each run gets its own, so the
 * request count cannot be shared or reset by the channel.
 */
export function sandboxedFetch(
  fetcher: Fetcher = (input, init) => fetch(input, init),
): (url: string, init?: { headers?: Record<string, string> }) => Promise<ChannelResponse> {
  let requests = 0;

  return async (raw, init) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init?.headers ?? {})) {
      if (ALLOWED_HEADERS.has(name.toLowerCase())) headers[name] = String(value);
    }

    let target = raw;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const problem = urlProblem(target);
      if (problem) throw new ChannelFetchError(`Cannot fetch that address: ${problem}.`);

      requests += 1;
      if (requests > MAX_REQUESTS_PER_RUN) {
        throw new ChannelFetchError(`A channel may make ${MAX_REQUESTS_PER_RUN} requests per run.`);
      }

      const response = await fetcher(target, {
        method: 'GET',
        headers,
        // Followed by hand, so every hop is checked like the first.
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        target = new URL(location, target).toString();
        continue;
      }

      const body = await readCapped(response);
      return {
        ok: response.ok,
        status: response.status,
        text: async () => body,
        json: async <T>() => JSON.parse(body) as T,
      };
    }
    throw new ChannelFetchError('Too many redirects.');
  };
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ChannelFetchError(`Response is larger than ${MAX_RESPONSE_BYTES / 1024} KB.`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}
