/**
 * VestaPilot: one Worker and one Durable Object that let an AI assistant post
 * to a Vestaboard without ever holding its key, and without being able to
 * cross the limits its owner set.
 *
 * This file only routes. Three surfaces:
 *
 *   /mcp                 the tools an assistant calls        src/mcp/
 *   /oauth/*             how an assistant gets permission    src/oauth/
 *   /, /setup, /owner/*  the pages the owner uses            src/owner/
 *
 * All state lives in the Instance Durable Object (src/instance.ts).
 */

import { ArbiterError } from './arbiter/arbiter.js';
import { scrub } from './crypto.js';
import { json } from './http.js';
import { handleMcp } from './mcp/endpoint.js';
import { handleOAuth, isOAuthPath } from './oauth/routes.js';
import { errorPage } from './owner/pages.js';
import { handleOwner, isOwnerPath } from './owner/routes.js';
import type { Env } from './types.js';

export { Instance } from './instance.js';

/** Documents written for the assistant, served with this deployment's address filled in. */
const AGENT_DOCS = new Set(['/skill.md', '/heartbeat.md']);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      return await route(request, env, url);
    } catch (error) {
      const refusal = ArbiterError.parse(error);
      if (refusal) return json({ error: refusal.code, message: refusal.detail }, refusal.status);
      // Scrub before anything reaches a log: an error quoting a request could
      // otherwise put a token into the Worker's logs.
      console.error('unhandled', error instanceof Error ? scrub(error.message) : 'unknown');
      return url.pathname === '/mcp' || isOAuthPath(url.pathname)
        ? json({ error: 'internal_error', message: 'Something went wrong on the server.' }, 500)
        : errorPage('Something went wrong', 'The server hit an unexpected error. Try again.', 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;

  if (path === '/mcp') return handleMcp(request, env, url.origin);
  if (isOAuthPath(path)) return handleOAuth(request, env, url);
  if (isOwnerPath(path)) return handleOwner(request, env, url);
  if (path === '/health') return json({ ok: true });

  if (AGENT_DOCS.has(path) && request.method === 'GET') {
    const asset = await env.ASSETS.fetch(new Request(new URL(path, url.origin)));
    if (!asset.ok) return asset;
    return new Response((await asset.text()).replaceAll('{{ORIGIN}}', url.origin), {
      headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  return env.ASSETS.fetch(request);
}
