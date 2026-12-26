/**
 * Request and response helpers shared by the route modules.
 */

import type { Instance } from './instance.js';
import type { Env } from './types.js';

export const SESSION_COOKIE = 'vp_session';
const FLASH_COOKIE = 'vp_flash';

/** There is one Durable Object per deployment, and this is its name. */
export function instance(env: Env): DurableObjectStub<Instance> {
  return env.INSTANCE.get(env.INSTANCE.idFromName('instance'));
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 303, headers });
}

/**
 * Every page is server-rendered with no script at all, so the policy can be
 * as tight as a policy gets. `form-action` is left out on purpose: browsers
 * apply it to the redirect that follows a form post, which would block the
 * OAuth consent screen from returning to the client.
 */
export function html(body: string, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    // Not no-referrer: that makes a browser send "Origin: null" on this site's
    // own form posts. same-origin still sends nothing to any other site.
    'referrer-policy': 'same-origin',
  });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(body, { status, headers });
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function cookie(request: Request, name: string, value: string, maxAge: number): string {
  // Secure everywhere except plain-http local development, where a Secure
  // cookie would simply never be sent back.
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function sessionCookie(request: Request, session: string): string {
  return cookie(request, SESSION_COOKIE, session, 30 * 24 * 60 * 60);
}

export function clearSessionCookie(request: Request): string {
  return cookie(request, SESSION_COOKIE, '', 0);
}

export interface Flash {
  kind: 'ok' | 'err';
  text: string;
}

/** A one-shot message carried across the redirect that follows a form post. */
export function flashCookie(request: Request, flash: Flash): string {
  return cookie(request, FLASH_COOKIE, `${flash.kind}:${flash.text.slice(0, 600)}`, 30);
}

export function readFlash(request: Request): { flash: Flash | null; clear: string[] } {
  const raw = readCookie(request, FLASH_COOKIE);
  if (!raw) return { flash: null, clear: [] };
  const kind = raw.startsWith('err:') ? 'err' : 'ok';
  return {
    flash: { kind, text: raw.slice(raw.indexOf(':') + 1) },
    clear: [cookie(request, FLASH_COOKIE, '', 0)],
  };
}

/** True when the request carries a live owner session. */
export async function isOwner(request: Request, env: Env): Promise<boolean> {
  const session = readCookie(request, SESSION_COOKIE);
  if (!session) return false;
  return instance(env).checkSession(session);
}

/**
 * Refuse a state-changing request that another site caused.
 *
 * The session cookie is SameSite=Lax, which already keeps it off cross-site
 * form posts. This is the second check: the browser's own statement of where
 * the request came from has to match this deployment.
 */
export function sameOrigin(request: Request): boolean {
  // Sec-Fetch-Site is set by the browser itself and a page cannot forge it.
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin';
  // Older browsers and non-browser clients: fall back to Origin. A client
  // that sends neither is not a browser carrying someone's cookie.
  const origin = request.headers.get('origin');
  return origin === null || origin === new URL(request.url).origin;
}

export function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? (match[1] as string) : null;
}
