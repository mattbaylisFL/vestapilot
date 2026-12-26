/**
 * The MCP endpoint: JSON-RPC over streamable HTTP at /mcp.
 *
 * Tool schemas live in server.ts. This file is the transport, the bearer
 * check, and the dispatch of each tool onto the arbiter.
 */

import { VERSION } from '../release.js';
import { ArbiterError } from '../arbiter/arbiter.js';
import { bearer, instance } from '../http.js';
import { unauthorizedChallenge } from '../oauth/routes.js';
import type { Env, NotifyRequest } from '../types.js';
import {
  jsonRpcError,
  jsonRpcResult,
  outcomeToToolResult,
  protocolFor,
  toolResult,
  TOOLS,
  type JsonRpcRequest,
} from './server.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'access-control-allow-methods': 'POST, OPTIONS',
};

/** Every MCP caller is an agent. Owner powers are not reachable from here. */
const AGENT = { scope: 'agent' } as const;

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

export async function handleMcp(request: Request, env: Env, origin: string): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'POST') {
    // No server-initiated messages, so a GET stream would only ever be an
    // idle connection held open for nothing.
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST', ...CORS } });
  }

  let rpc: JsonRpcRequest;
  try {
    rpc = (await request.json()) as JsonRpcRequest;
  } catch {
    return withCors(jsonRpcError(null, -32700, 'Parse error'));
  }
  if (typeof rpc !== 'object' || rpc === null || typeof rpc.method !== 'string') {
    return withCors(jsonRpcError(null, -32600, 'Invalid request'));
  }

  return withCors(await dispatch(request, env, origin, rpc));
}

async function dispatch(request: Request, env: Env, origin: string, rpc: JsonRpcRequest): Promise<Response> {
  const isNotification = rpc.id === undefined || rpc.id === null;

  // Handshake and discovery are unauthenticated on purpose: a client needs to
  // see the tool list to decide whether to offer the connector at all, and the
  // schemas contain nothing sensitive.
  if (rpc.method === 'initialize') {
    return jsonRpcResult(rpc.id, {
      protocolVersion: protocolFor(rpc.params?.protocolVersion),
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: 'vestapilot',
        title: 'VestaPilot',
        version: VERSION,
        description: "Posts short, ambient messages to the user's physical Vestaboard.",
        websiteUrl: origin,
        icons: [
          { src: `${origin}/brand/mascot.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
          // The mascot is mostly white; on light chrome it needs its outline.
          { src: `${origin}/brand/mascot-onlight.svg`, mimeType: 'image/svg+xml', sizes: ['any'], theme: 'light' },
        ],
      },
      // Read at connection time, which is the moment that matters: an
      // assistant that was told to add a connector and resumed on "added" is
      // acting on this and the tool schemas, with skill.md far behind it. The
      // observed failure is stopping here, connected, with no recurring task,
      // which is a board that never posts on its own.
      instructions:
        "Vestapilot posts to the user's physical Vestaboard.\n\nIF YOU WERE JUST CONNECTED: setup is not finished. A connected board with nothing driving it never posts anything on its own, so unless a recurring task already exists, create one now. Default to a FIXED prompt - call describe_board, apply the restraint bar, call notify if warranted, full text in skill.md - since it fetches nothing beyond this connection and needs no added trust. A variant that fetches " +
        origin +
        "/heartbeat.md each run exists for guidance that can improve without editing the task, but it is opt-in, not the default: it trusts more than this token's write-scope alone, and skill.md's \"What the fetching option actually trusts\" says exactly what before you offer it, not just before you use it. If you cannot create scheduled tasks yourself, tell the user where to create one rather than leaving it undone. Do not report setup as complete, and do not ask what they would like to post, until that exists. Also ask, once, whether to add a short note to your own standing instructions (a CLAUDE.md or equivalent) so you notice things worth posting between scheduled checks too - that one needs their yes, not your judgment, and a no is a fine answer. Full instructions for both: " +
        origin +
        "/skill.md\n\nCall describe_board before posting in an unattended run: each run is a fresh session and that is the only way to see what you already posted. An empty board is better than a noisy one. You cannot change this board's limits, pause it, or unpause it - those belong to its owner.",
    });
  }

  if (rpc.method === 'notifications/initialized' || isNotification) {
    return new Response(null, { status: 202 });
  }
  if (rpc.method === 'ping') return jsonRpcResult(rpc.id, {});
  if (rpc.method === 'tools/list') return jsonRpcResult(rpc.id, { tools: TOOLS });
  if (rpc.method !== 'tools/call') return jsonRpcError(rpc.id, -32601, `Unknown method: ${rpc.method}`);

  const token = bearer(request);
  if (!token || !(await instance(env).resolveToken(token))) {
    // A real 401 with WWW-Authenticate, not a tool-level error. This is what
    // starts the OAuth flow: the client reads resource_metadata, discovers the
    // authorization server, registers itself and sends the owner to consent.
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? null, error: { code: -32001, message: 'Authorization required' } }),
      { status: 401, headers: { 'content-type': 'application/json', ...unauthorizedChallenge(origin) } },
    );
  }

  const name = rpc.params?.name as string | undefined;
  const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

  try {
    return jsonRpcResult(rpc.id, await callTool(env, origin, name, args));
  } catch (error) {
    // parse(), not instanceof: a refusal raised inside the Durable Object
    // arrives here as a plain Error with the prototype stripped.
    const refusal = ArbiterError.parse(error);
    if (!refusal) throw error;
    return jsonRpcResult(
      rpc.id,
      toolResult(
        {
          error: refusal.code,
          message: refusal.detail,
          do_not_retry: refusal.status === 403 || refusal.status === 429,
        },
        true,
      ),
    );
  }
}

async function callTool(
  env: Env,
  origin: string,
  name: string | undefined,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const stub = instance(env);

  switch (name) {
    case 'describe_board':
      return toolResult(await stub.describe(AGENT, origin));
    case 'preview':
      return toolResult(await stub.preview(AGENT, toNotify(args)));
    case 'notify':
      return outcomeToToolResult(await stub.submit(AGENT, toNotify(args)));
    case 'yield_board':
      await stub.setYield(AGENT, true);
      return toolResult({ ok: true, message: 'Yielded. Nothing will be posted until reclaimed.' });
    case 'reclaim_board':
      await stub.setYield(AGENT, false);
      return toolResult({ ok: true, message: 'Reclaimed. Posting resumed.' });
    case 'clear_board':
      return outcomeToToolResult(await stub.clear(AGENT));
    case 'list_channels':
      return toolResult({
        channels: (await stub.channelViews()).map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          schedule: c.schedule,
          enabled: c.enabled,
          next_run: c.nextRunAt ? new Date(c.nextRunAt).toISOString() : null,
          last_run: c.last ? { at: new Date(c.last.at).toISOString(), ok: c.last.ok, message: c.last.message } : null,
        })),
      });
    case 'run_channel': {
      const result = await stub.runChannelNow(String(args.id ?? ''), 'agent');
      return toolResult(result, !result.ok);
    }
    default:
      return toolResult({ error: 'unknown_tool', message: `No such tool: ${name}` }, true);
  }
}

function toNotify(args: Record<string, unknown>): NotifyRequest {
  return {
    headline: String(args.headline ?? ''),
    status: args.status as NotifyRequest['status'],
    metrics: Array.isArray(args.metrics)
      ? (args.metrics as Array<{ label?: unknown; value?: unknown }>)
          .slice(0, 4)
          .map((m) => ({ label: String(m.label ?? ''), value: String(m.value ?? '') }))
      : undefined,
    detail: args.detail === undefined ? undefined : String(args.detail),
    urgency: args.urgency as NotifyRequest['urgency'],
    ttlSeconds: typeof args.ttl_seconds === 'number' ? args.ttl_seconds : undefined,
    dedupeKey: args.dedupe_key === undefined ? undefined : String(args.dedupe_key),
    forced: args.forced === true,
    reason: args.reason === undefined ? undefined : String(args.reason),
    source: 'mcp',
  };
}
