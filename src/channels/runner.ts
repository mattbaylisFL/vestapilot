/**
 * Runs one channel, safely.
 *
 * Checks the owner's settings against the channel's schema, hands the channel
 * its narrow context, bounds how long it may take, and cleans up whatever it
 * returns. Nothing here posts: the result goes to the arbiter like any other
 * request.
 */

import type { NotifyRequest } from '../types.js';
import type { ChannelContent, ChannelDefinition, SettingField, SettingsSchema } from './define.js';
import { sandboxedFetch } from './fetch.js';

/** A whole run, fetches included, may take this long. */
export const RUN_TIMEOUT_MS = 20_000;

export type StoredSettings = Record<string, string | number | boolean>;

export type SettingsResult =
  | { ok: true; settings: StoredSettings }
  | { ok: false; message: string };

/**
 * Turn submitted values into typed, validated settings.
 *
 * `raw` holds strings from a form or values already stored. A secret field
 * left blank keeps the value in `previous`, because the owner page never
 * shows a secret back and an empty box must not erase it.
 */
export function readSettings(
  schema: SettingsSchema,
  raw: Record<string, unknown>,
  previous: StoredSettings = {},
): SettingsResult {
  const settings: StoredSettings = {};

  for (const [key, field] of Object.entries(schema)) {
    let value = raw[key];
    if (field.type === 'boolean') {
      // Absent means "never set", which takes the default. A form reports an
      // unticked box explicitly, as 'off'.
      settings[key] =
        value === undefined || value === null
          ? (field.default ?? false)
          : value === true || value === 'on' || value === 'true' || value === '1';
      continue;
    }

    if (typeof value === 'string') value = value.trim();
    if (value === undefined || value === null || value === '') {
      if (field.secret && previous[key] !== undefined) {
        settings[key] = previous[key] as string | number;
        continue;
      }
      if (field.default !== undefined) {
        settings[key] = field.default;
        continue;
      }
      if (field.required) return { ok: false, message: `${field.label} is required.` };
      continue;
    }

    const checked = checkValue(field, value);
    if (typeof checked === 'object') return { ok: false, message: `${field.label}: ${checked.problem}` };
    settings[key] = checked;
  }

  return { ok: true, settings };
}

function checkValue(field: SettingField, value: unknown): string | number | { problem: string } {
  switch (field.type) {
    case 'number': {
      const number = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(number)) return { problem: 'must be a number.' };
      if (field.min !== undefined && number < field.min) return { problem: `must be at least ${field.min}.` };
      if (field.max !== undefined && number > field.max) return { problem: `must be at most ${field.max}.` };
      return number;
    }
    case 'date': {
      const text = String(value);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
        return { problem: 'must be a date like 2027-01-31.' };
      }
      return text;
    }
    case 'select': {
      const text = String(value);
      return field.options.includes(text) ? text : { problem: `must be one of ${field.options.join(', ')}.` };
    }
    default: {
      const text = String(value);
      const max = field.type === 'string' ? (field.maxLength ?? 500) : 500;
      return text.length > max ? { problem: `must be ${max} characters or fewer.` } : text;
    }
  }
}

export type RunResult =
  | { kind: 'content'; request: NotifyRequest }
  | { kind: 'nothing' }
  | { kind: 'error'; message: string };

export interface RunOptions {
  now: number;
  timezone: string;
  board: { rows: number; cols: number };
  /** Replaced in tests so a channel can run against recorded responses. */
  fetcher?: (input: string, init: RequestInit) => Promise<Response>;
}

export async function runChannel(
  channel: ChannelDefinition,
  stored: StoredSettings,
  options: RunOptions,
): Promise<RunResult> {
  const checked = readSettings(channel.settings, stored, stored);
  if (!checked.ok) return { kind: 'error', message: checked.message };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const content = await Promise.race([
      Promise.resolve(
        channel.run({
          settings: checked.settings as never,
          now: new Date(options.now),
          timezone: options.timezone,
          board: options.board,
          fetch: sandboxedFetch(options.fetcher),
        }),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('The channel took too long.')), RUN_TIMEOUT_MS);
      }),
    ]);

    if (content === null || content === undefined) return { kind: 'nothing' };
    return toRequest(channel, content);
  } catch (error) {
    // The message only. A stack could quote a secret setting in a URL.
    return { kind: 'error', message: redact(error instanceof Error ? error.message : 'The channel failed.', checked.settings, channel) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Whatever a channel returns is treated as untrusted and shaped here. */
function toRequest(channel: ChannelDefinition, content: ChannelContent): RunResult {
  if (typeof content !== 'object' || typeof content.headline !== 'string' || content.headline.trim() === '') {
    return { kind: 'error', message: 'The channel returned content with no headline.' };
  }
  const ttl = Number(content.ttlSeconds);
  return {
    kind: 'content',
    request: {
      headline: content.headline.slice(0, 200),
      status: content.status,
      metrics: Array.isArray(content.metrics)
        ? content.metrics.slice(0, 4).map((m) => ({ label: String(m.label).slice(0, 40), value: String(m.value).slice(0, 40) }))
        : undefined,
      detail: typeof content.detail === 'string' ? content.detail.slice(0, 400) : undefined,
      // A channel cannot be urgent and cannot force its way through quiet
      // hours, whatever it returns.
      urgency: content.urgency === 'normal' ? 'normal' : 'ambient',
      forced: false,
      ttlSeconds: Number.isFinite(ttl) && ttl > 0 ? Math.min(Math.floor(ttl), 24 * 60 * 60) : undefined,
      dedupeKey: `channel:${channel.id}:${typeof content.dedupeKey === 'string' ? content.dedupeKey.slice(0, 60) : ''}`,
      reason: `Channel: ${channel.name}`,
      source: 'channel',
    },
  };
}

/** Keep secret settings out of anything that is stored or shown. */
function redact(message: string, settings: StoredSettings, channel: ChannelDefinition): string {
  let clean = message.slice(0, 300);
  for (const [key, field] of Object.entries(channel.settings)) {
    const value = settings[key];
    if (field.secret && typeof value === 'string' && value.length > 0) clean = clean.split(value).join('[secret]');
  }
  return clean;
}
