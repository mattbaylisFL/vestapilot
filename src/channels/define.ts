/**
 * The channel contract.
 *
 * A channel is one folder under src/channels/ that produces something worth
 * showing on a schedule: the weather, a countdown, the next thing on a
 * calendar. It returns content, or null when there is nothing worth a glance.
 *
 * A channel never posts. It hands content back and the arbiter decides whether
 * and when it reaches the board, so an author never thinks about fitting text
 * to a grid, pacing writes, quiet hours or the daily cap.
 *
 * A channel receives the context object below and nothing else: no
 * environment, no storage, no board client, no other channel's settings. That
 * is what makes a channel written by a stranger safe to run.
 */

import type { Metric, Status } from '../core/fit/layout.js';

/** One field on the channel's settings form. */
export type SettingField =
  | (FieldBase & { type: 'string'; default?: string; placeholder?: string; maxLength?: number })
  | (FieldBase & { type: 'number'; default?: number; min?: number; max?: number })
  | (FieldBase & { type: 'date'; default?: string })
  | (FieldBase & { type: 'boolean'; default?: boolean })
  | (FieldBase & { type: 'select'; options: readonly string[]; default?: string });

interface FieldBase {
  /** Shown beside the field on the owner page. */
  label: string;
  /** One line of help under the field. */
  help?: string;
  required?: boolean;
  /**
   * Write-only: never shown again on the owner page once saved. Use it for
   * anything that grants access, such as a private calendar address.
   */
  secret?: boolean;
}

export type SettingsSchema = Record<string, SettingField>;

/** The value type each kind of field produces. */
type ValueOf<F extends SettingField> = F['type'] extends 'number'
  ? number
  : F['type'] extends 'boolean'
    ? boolean
    : string;

/** The settings object a channel's `run` receives, typed from its schema. */
export type SettingsOf<S extends SettingsSchema> = {
  [K in keyof S]: S[K] extends { required: true } | { default: unknown } | { type: 'boolean' }
    ? ValueOf<S[K]>
    : ValueOf<S[K]> | undefined;
};

/**
 * When a channel runs, in the board's timezone.
 *
 *   { at: ['07:00', '17:30'] }   at these times of day
 *   { every: '30m' }             on an interval: minutes (m) or hours (h),
 *                                15 minutes at the least
 */
export type Schedule = { at: readonly string[] } | { every: string };

/** What a channel hands back. The same shape an assistant posts. */
export interface ChannelContent {
  /** The one thing guaranteed to survive fitting. Keep it short. */
  headline: string;
  /** A single color chip beside the headline. */
  status?: Status;
  /** Up to four label and value pairs. */
  metrics?: Metric[];
  /** Supporting text. The first thing dropped when space is tight. */
  detail?: string;
  /**
   * `ambient` (the default) waits out quiet hours. `normal` is refused during
   * them. A channel cannot post `urgent`: only a person or an assistant can.
   */
  urgency?: 'ambient' | 'normal';
  /** Restore what was on the board before, after this many seconds. */
  ttlSeconds?: number;
  /** Defaults to the channel id, so a newer run replaces an unposted older one. */
  dedupeKey?: string;
}

/** A response from the context's `fetch`. */
export interface ChannelResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface ChannelContext<S extends SettingsSchema> {
  settings: SettingsOf<S>;
  /** The moment of this run. Use it, never `new Date()`, so tests are exact. */
  now: Date;
  /** The owner's timezone, for example "America/New_York". */
  timezone: string;
  /** The board's size, for a channel that wants to adapt. */
  board: { rows: number; cols: number };
  /**
   * Fetch a public https address. GET only, a few requests per run, with a
   * timeout and a size cap. This is the only way out to the network.
   */
  fetch(url: string, init?: { headers?: Record<string, string> }): Promise<ChannelResponse>;
}

export interface ChannelDefinition<S extends SettingsSchema = SettingsSchema> {
  /** Lowercase letters, digits and dashes. Must match the folder name. */
  id: string;
  /** Shown on the owner page. */
  name: string;
  /** One sentence on what it puts on the board. */
  description: string;
  settings: S;
  schedule: Schedule;
  run(context: ChannelContext<S>): Promise<ChannelContent | null> | ChannelContent | null;
}

/** Declare a channel. The default export of every channel folder. */
export function defineChannel<const S extends SettingsSchema>(
  definition: ChannelDefinition<S>,
): ChannelDefinition<S> {
  return definition;
}
