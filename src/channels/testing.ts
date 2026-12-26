/**
 * The harness every channel test uses.
 *
 * Runs a channel exactly as the server does (settings checked, output
 * shaped, urgency capped) against a fixed clock and recorded responses, so a
 * channel test never touches the network or the real time.
 */

import { FLAGSHIP, type Geometry } from '../core/fit/layout.js';
import { solve } from '../core/fit/solver.js';
import type { NotifyRequest } from '../types.js';
import type { ChannelDefinition, SettingsSchema } from './define.js';
import { runChannel, type StoredSettings } from './runner.js';

export interface ChannelTestOptions {
  settings?: StoredSettings;
  /** An ISO time, for example "2027-03-01T12:00:00Z". */
  now: string;
  timezone?: string;
  board?: { rows: number; cols: number };
  /**
   * Recorded responses, keyed by the start of the address they answer. A
   * string is a 200 body; use { status, body } for anything else.
   */
  responses?: Record<string, string | { status: number; body: string }>;
}

export interface ChannelTestResult {
  /** What would be handed to the arbiter, or null when the channel had nothing. */
  content: NotifyRequest | null;
  /** The message the owner would see if the run failed. */
  error: string | null;
  /** Every address the channel asked for, in order. */
  requested: string[];
}

export async function testChannel<S extends SettingsSchema>(
  channel: ChannelDefinition<S>,
  options: ChannelTestOptions,
): Promise<ChannelTestResult> {
  const requested: string[] = [];
  const result = await runChannel(channel as unknown as ChannelDefinition, options.settings ?? {}, {
    now: Date.parse(options.now),
    timezone: options.timezone ?? 'UTC',
    board: options.board ?? { rows: 6, cols: 22 },
    fetcher: async (input) => {
      requested.push(input);
      const hit = Object.entries(options.responses ?? {}).find(([prefix]) => input.startsWith(prefix));
      if (!hit) return new Response('no recorded response', { status: 404 });
      const recorded = hit[1];
      return typeof recorded === 'string'
        ? new Response(recorded, { status: 200 })
        : new Response(recorded.body, { status: recorded.status });
    },
  });

  return {
    content: result.kind === 'content' ? result.request : null,
    error: result.kind === 'error' ? result.message : null,
    requested,
  };
}

/**
 * How content would land on a board. `lossy` means something had to be cut
 * or dropped to make it fit, which is worth knowing for text you chose.
 */
export function fitOnBoard(
  content: { headline: string; detail?: string },
  board: Geometry = FLAGSHIP,
): { fits: boolean; lossy: boolean; lines: string[] } {
  const fit = solve(content, board);
  return fit.ok
    ? { fits: true, lossy: fit.report.lossy, lines: fit.frame.lines }
    : { fits: false, lossy: true, lines: [] };
}
