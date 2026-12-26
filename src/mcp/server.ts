/**
 * MCP over streamable HTTP.
 *
 * The tool schemas below are the product's real instruction surface, not
 * documentation of it. A parameter description arrives at the moment the model
 * is filling in that parameter, which is worth more than the same sentence in a
 * file it read an hour ago. They are written to be read by a model
 * deciding what to send, so they say what survives and what gets dropped rather
 * than describing types the schema already declares.
 */

import type { SubmitOutcome } from '../arbiter/arbiter.js';

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOLS = new Set([PROTOCOL_VERSION, '2025-03-26', '2024-11-05']);

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export const TOOLS = [
  {
    name: 'describe_board',
    description:
      'Read the board state before deciding whether to post. Returns geometry, the user-set limits you cannot cross (pause, quiet hours, daily cap, do-not-post topics), how much of today\'s budget is left, who last wrote the board, and your recent post history. ' +
      'Call this first in a scheduled or unattended run: each run is a fresh session with no memory of the last one, so this is the only way to know whether you already posted an hour ago.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'preview',
    description:
      'Render content exactly as it would appear on the board without posting it. Consumes no write budget and never touches the physical board. ' +
      'Use it when you are unsure whether something will fit; the returned fit report names every transformation that would be applied, so you can shorten the text yourself rather than letting it be abbreviated for you.',
    inputSchema: contentSchema(false),
  },
  {
    name: 'notify',
    description:
      'Post a message to the board. ' +
      'The board hangs on a wall and a post interrupts a room, so post only when something is genuinely worth a glance: a change of plans, a thing to leave for, a small delight. An empty board is better than a noisy one. When in doubt, do not post. ' +
      'A 403 or 429 means the user said no, not the network: never retry or work around them.',
    inputSchema: contentSchema(true),
  },
  {
    name: 'yield_board',
    description:
      'Stop competing for the board and leave whatever else is writing to it alone. Use when the user says another source should own the display for a while.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'reclaim_board',
    description:
      'Resume posting after a yield, including after Vestapilot yielded automatically because something else kept overwriting the board.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'clear_board',
    description:
      'Blank the board. Counts against the write budget like any other post. An empty board is a legitimate end state, not an error.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_channels',
    description:
      'List the built-in content channels on this board (weather, countdown, calendar and so on), whether the owner has turned each one on, when it last ran and what happened. ' +
      'Channels post on their own schedule; check here before posting something a channel already covers.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'run_channel',
    description:
      'Run one channel now, outside its schedule, for example when the user asks for the weather on the board. Only channels the owner has turned on can be run. ' +
      'The result goes through the same limits as any post, so it can be refused or held like one.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The channel id from list_channels, e.g. "weather".' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
] as const;

function contentSchema(includeDelivery: boolean): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    headline: {
      type: 'string',
      description:
        'The single most important thing, and the only field guaranteed to survive. 20 characters or fewer is shown verbatim; longer is abbreviated, then truncated. Write it as you want it read: it is cast to uppercase because the board has no lowercase flaps.',
    },
    status: {
      type: 'string',
      enum: ['ok', 'warn', 'error', 'info', 'none'],
      description:
        'Renders as a single color chip beside the headline. Use this instead of spelling the word out: a chip costs one cell, the word OK costs two and SUCCESS costs seven.',
    },
    metrics: {
      type: 'array',
      maxItems: 4,
      description:
        'Up to four label/value pairs, rendered as an aligned grid with the values right-aligned. Ordered by importance: if space runs short, the last one is dropped first. Labels are compressed before anything is dropped.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Short label, e.g. DURATION.' },
          value: { type: 'string', description: 'The value, e.g. 4M12S. Never abbreviated.' },
        },
        required: ['label', 'value'],
        additionalProperties: false,
      },
    },
    detail: {
      type: 'string',
      description:
        'Supporting context. This is the first thing dropped when space is tight, so never put anything load-bearing here.',
    },
  };

  if (includeDelivery) {
    properties.urgency = {
      type: 'string',
      enum: ['ambient', 'normal', 'urgent'],
      description:
        'ambient waits for a natural gap and is held until morning during quiet hours rather than rejected. normal takes the next write window and is rejected during quiet hours. urgent preempts, and may bypass quiet hours only when forced is also true. Default normal. Prefer ambient for anything a scheduled run decided on its own.',
    };
    properties.ttl_seconds = {
      type: 'integer',
      description:
        'Restore whatever was on the board before this post, after this many seconds. Use for something transient that should not become the board\'s resting state.',
    };
    properties.dedupe_key = {
      type: 'string',
      description:
        'Pending posts sharing a key collapse to the most recent one. Use a stable key for a repeatedly-updated fact, e.g. "weather" or "build-status", so a queue cannot fill with stale versions of the same thing.',
    };
    properties.forced = {
      type: 'boolean',
      description:
        'Bypass quiet hours. Only honored together with urgency "urgent", and logged distinctly. This wakes someone up: use it for something genuinely worth being woken for.',
    };
    properties.reason = {
      type: 'string',
      description:
        'One short line on why you decided this was worth the wall. Shown to the user in their history, never displayed on the board. Write it for a person reviewing whether to keep trusting you.',
    };
  }

  return { type: 'object', properties, required: ['headline'], additionalProperties: false };
}

export function protocolFor(requested: unknown): string {
  return typeof requested === 'string' && SUPPORTED_PROTOCOLS.has(requested)
    ? requested
    : PROTOCOL_VERSION;
}

export function jsonRpcResult(id: string | number | null | undefined, result: unknown): Response {
  return Response.json({ jsonrpc: '2.0', id: id ?? null, result });
}

export function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): Response {
  return Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
}

/** MCP tool results are content blocks; structured data rides as JSON text. */
export function toolResult(payload: unknown, isError = false): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

/**
 * Turn an arbiter outcome into a tool result.
 *
 * Refusals are returned as tool results rather than transport errors on
 * purpose: the model needs to read "paused by the user, do not retry" and act
 * on it, and a JSON-RPC error is far more likely to be handled as a transient
 * failure worth retrying, which is the opposite of what a 403 here means.
 */
export function outcomeToToolResult(outcome: SubmitOutcome): Record<string, unknown> {
  return toolResult(
    {
      posted: outcome.outcome === 'posted',
      outcome: outcome.outcome,
      status: outcome.status,
      message: outcome.message,
      scheduled_for: outcome.scheduledFor ? new Date(outcome.scheduledFor).toISOString() : null,
      fit_report: outcome.fitReport ?? null,
      frame_preview: outcome.framePreview ?? null,
      do_not_retry: outcome.status === 403 || outcome.status === 429 || outcome.status === 422,
    },
    !outcome.accepted,
  );
}
