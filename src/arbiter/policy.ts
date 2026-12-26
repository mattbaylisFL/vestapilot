/**
 * The arbiter's rules, as pure functions.
 *
 * Everything here answers "given this state, what should happen" and nothing
 * here does it. No storage, no clock, no network: the Durable Object in
 * arbiter.ts reads state, asks these functions, and carries out the answer.
 * That is what lets the rules be tested exhaustively without a Durable Object.
 *
 * The order of the checks inside each function is part of the behavior.
 */

import { hashFrame, type Content, type Frame, type Geometry } from '../core/fit/layout.js';
import { solve, type FitReport } from '../core/fit/solver.js';
import { inQuietHours, quietHoursEndAt } from '../core/time.js';
import type { BoardOwner, BoardSettings, Scope, Urgency } from '../types.js';

/** Vestaboard drops messages sent more often than this. */
export const WRITE_WINDOW_MS = 15_000;
/** How long to stay out of the way after someone else writes the board. */
export const FOREIGN_BACKOFF_MS = 10 * 60_000;
/** Foreign writes tolerated inside the rolling window before yielding. */
export const MAX_RESTORES_PER_WINDOW = 3;
export const RESTORE_WINDOW_MS = 60 * 60_000;
/** The queue is a short buffer behind the write window, not a backlog. */
export const MAX_QUEUE_LENGTH = 25;
/** Nothing waits longer than this; a message that old has lost its meaning. */
export const MAX_QUEUE_AGE_MS = 12 * 60 * 60_000;

export interface PendingWrite {
  id: string;
  frame: Frame;
  frameHash: string;
  urgency: Urgency;
  dedupeKey?: string;
  ttlSeconds?: number;
  reason?: string;
  source: string;
  submittedAt: number;
  eligibleAt: number;
  /** Times the board itself refused this for its own quiet hours. */
  boardQuietAttempts?: number;
  report: FitReport;
}

export interface Coexistence {
  owner: BoardOwner;
  lastForeignAt?: number;
  /** Hash of the foreign content last seen, so one write is counted once. */
  lastForeignHash?: string;
  lastCheckedAt?: number;
  restoreCount: number;
  restoreWindowStart: number;
  /** Set automatically when another source keeps overwriting the board. */
  yielded: boolean;
  /** Set by a person or an agent choosing to step aside. */
  manuallyYielded: boolean;
  yieldedBy?: Scope;
}

export const DEFAULT_COEXISTENCE: Coexistence = {
  owner: 'unknown',
  restoreCount: 0,
  restoreWindowStart: 0,
  yielded: false,
  manuallyYielded: false,
};

export function rank(urgency: Urgency): number {
  return urgency === 'urgent' ? 2 : urgency === 'normal' ? 1 : 0;
}

// --- admission: may this content be posted, and when --------------------------

export interface AdmitInput {
  now: number;
  content: Content;
  geometry: Geometry;
  urgency: Urgency;
  forced: boolean;
  settings: BoardSettings;
  postedToday: number;
  coexistence: Coexistence;
  /** Hash of the frame we last put on the board, if any. */
  currentFrameHash: string | undefined;
  queueLength: number;
  lastWriteAt: number;
}

export type Admission =
  /** Refused by one of the owner's rules. Recorded in the history. */
  | { kind: 'reject'; status: number; message: string }
  /** The content cannot be made to fit. Costs nothing and is not recorded. */
  | { kind: 'unfit'; message: string }
  /** The same frame is already showing. */
  | { kind: 'duplicate'; frame: Frame; report: FitReport }
  | {
      kind: 'accept';
      frame: Frame;
      frameHash: string;
      report: FitReport;
      /** When this may first go to the board. */
      eligibleAt: number;
      /** True when it can be written in this same call. */
      postNow: boolean;
      /** If not now, when the alarm should try. */
      scheduledFor: number;
      /** An urgent, forced post that went through quiet hours. */
      forcedThroughQuiet: boolean;
    };

export function admit(input: AdmitInput): Admission {
  const { now, settings, urgency, coexistence } = input;

  // 1. The pause switch. First, because it is the one control documented as
  //    absolute and independent of any assistant.
  if (settings.paused) {
    return { kind: 'reject', status: 403, message: 'Board is paused by the user. Do not retry.' };
  }

  // 2. Fit. Before any budget is spent, so a caller that sent unpostable
  //    content learns that without consuming a write.
  const fit = solve(input.content, input.geometry);
  if (!fit.ok) return { kind: 'unfit', message: fit.message };
  const frameHash = hashFrame(fit.frame.codes);

  // 3. The daily cap. No urgency exemption, deliberately: the cap is the
  //    owner's budget for how much lands on their wall in a day, and a budget
  //    an eager caller can opt out of is not a budget.
  if (settings.dailyCap <= 0) {
    return { kind: 'reject', status: 429, message: 'Daily post cap is set to zero. Do not retry.' };
  }
  if (input.postedToday >= settings.dailyCap) {
    return {
      kind: 'reject',
      status: 429,
      message: `Daily cap of ${settings.dailyCap} posts reached. Do not retry until tomorrow.`,
    };
  }

  // 4. Quiet hours. The one thing urgency may override, and only with an
  //    explicit `forced`. Ambient posts wait for morning instead of failing.
  let eligibleAt = now;
  const quiet = inQuietHours(now, settings.quietStart, settings.quietEnd, settings.timezone);
  const forcedThroughQuiet = quiet && urgency === 'urgent' && input.forced;
  if (quiet && !forcedThroughQuiet) {
    if (urgency !== 'ambient') {
      return {
        kind: 'reject',
        status: 429,
        message: `Quiet hours until ${settings.quietEnd}. Do not retry; send urgency "ambient" to have it held until morning instead.`,
      };
    }
    eligibleAt = quietHoursEndAt(now, settings.quietStart, settings.quietEnd, settings.timezone);
  }

  // 5. Coexistence. A yielded board takes only urgent posts, and a board
  //    someone else just wrote to is left alone for a while.
  if (coexistence.manuallyYielded && urgency !== 'urgent') {
    return { kind: 'reject', status: 403, message: 'Board is yielded. Reclaim it before posting.' };
  }
  if (coexistence.yielded && urgency !== 'urgent') {
    return {
      kind: 'reject',
      status: 403,
      message:
        'Another source keeps overwriting this board, so Vestapilot has stopped competing for it. Reclaim it from the owner page.',
    };
  }
  if (
    coexistence.owner === 'foreign' &&
    urgency !== 'urgent' &&
    coexistence.lastForeignAt !== undefined &&
    now - coexistence.lastForeignAt < FOREIGN_BACKOFF_MS
  ) {
    eligibleAt = Math.max(eligibleAt, coexistence.lastForeignAt + FOREIGN_BACKOFF_MS);
  }

  // 6. Already showing. Only when it would post now: a held copy of the
  //    current frame may be exactly right by the time it is due.
  if (input.currentFrameHash === frameHash && eligibleAt <= now) {
    return { kind: 'duplicate', frame: fit.frame, report: fit.report };
  }

  // 7. Room in the queue.
  if (input.queueLength >= MAX_QUEUE_LENGTH) {
    return {
      kind: 'reject',
      status: 429,
      message: `${MAX_QUEUE_LENGTH} messages are already waiting for this board. It posts one every 15 seconds at most, so nothing further can be accepted until the queue drains. Do not retry immediately.`,
    };
  }

  const windowClearAt = input.lastWriteAt + WRITE_WINDOW_MS;
  return {
    kind: 'accept',
    frame: fit.frame,
    frameHash,
    report: fit.report,
    eligibleAt,
    postNow: now >= windowClearAt && eligibleAt <= now,
    scheduledFor: Math.max(windowClearAt, eligibleAt),
    forcedThroughQuiet,
  };
}

/**
 * Add a write to the queue. Writes sharing a dedupe key collapse to the
 * newest, and so do identical frames, so a queue cannot fill with stale
 * versions of the same fact.
 */
export function enqueue(queue: PendingWrite[], pending: PendingWrite): PendingWrite[] {
  return [
    ...queue.filter(
      (item) =>
        (pending.dedupeKey === undefined || item.dedupeKey !== pending.dedupeKey) &&
        item.frameHash !== pending.frameHash,
    ),
    pending,
  ];
}

// --- draining: what the alarm does with the queue ------------------------------

export interface DrainInput {
  now: number;
  queue: PendingWrite[];
  settings: BoardSettings;
  postedToday: number;
  coexistence: Coexistence;
}

export type DrainAction =
  | { kind: 'idle' }
  /** Nothing is due yet. Come back at `until`. */
  | { kind: 'wait'; until: number }
  /** The next write is due but quiet hours began. It is held to `until`. */
  | { kind: 'hold'; until: number }
  /** The next write is no longer allowed. It is removed and recorded. */
  | { kind: 'drop'; item: PendingWrite; reason: string }
  | { kind: 'post'; item: PendingWrite };

export interface DrainResult {
  /** Writes that sat too long. Removed and recorded as expired. */
  expired: PendingWrite[];
  /** The queue as it should be stored after this step. */
  queue: PendingWrite[];
  action: DrainAction;
}

/**
 * One step of the queue. The rules are re-checked here, at the moment of
 * writing, because the owner may have paused the board or the day's budget
 * may have run out while a write was waiting.
 */
export function drain(input: DrainInput): DrainResult {
  const { now, settings } = input;
  const expired = input.queue.filter((item) => now - item.submittedAt > MAX_QUEUE_AGE_MS);
  const queue = input.queue.filter((item) => now - item.submittedAt <= MAX_QUEUE_AGE_MS);
  if (queue.length === 0) return { expired, queue, action: { kind: 'idle' } };

  const next = queue
    .filter((item) => item.eligibleAt <= now)
    .sort((a, b) =>
      a.urgency === b.urgency ? a.submittedAt - b.submittedAt : rank(b.urgency) - rank(a.urgency),
    )[0];
  if (!next) {
    return { expired, queue, action: { kind: 'wait', until: Math.min(...queue.map((i) => i.eligibleAt)) } };
  }

  if (inQuietHours(now, settings.quietStart, settings.quietEnd, settings.timezone)) {
    const until = quietHoursEndAt(now, settings.quietStart, settings.quietEnd, settings.timezone);
    return {
      expired,
      queue: queue.map((item) => (item.id === next.id ? { ...item, eligibleAt: until } : item)),
      action: { kind: 'hold', until },
    };
  }

  const without = queue.filter((item) => item.id !== next.id);
  const reason = blockedFromDraining(next, input);
  if (reason) return { expired, queue: without, action: { kind: 'drop', item: next, reason } };
  return { expired, queue: without, action: { kind: 'post', item: next } };
}

function blockedFromDraining(pending: PendingWrite, input: DrainInput): string | null {
  const { settings, coexistence } = input;
  if (settings.paused) return 'board paused after this was queued';
  if (settings.dailyCap > 0 && input.postedToday >= settings.dailyCap) {
    return `daily cap of ${settings.dailyCap} reached before this could post`;
  }
  if (pending.urgency !== 'urgent') {
    if (coexistence.manuallyYielded) return 'board yielded after this was queued';
    if (coexistence.yielded) return 'board auto-yielded to another source after this was queued';
  }
  return null;
}

// --- coexistence: noticing that something else wrote to the board --------------

export interface Observation {
  now: number;
  coexistence: Coexistence;
  /** False when the board could not be read at all. */
  readable: boolean;
  /** The message on the board carries an id we posted. */
  idIsOurs: boolean;
  /** The layout on the board matches the last frame we posted. */
  layoutIsOurs: boolean;
  /** Hash of what the board shows now. */
  liveHash: string;
  /** False until this instance has written to the board at least once. */
  everPosted: boolean;
}

/**
 * Update our belief about who owns the board after reading it.
 *
 * A foreign write is counted once, when its content is first seen. The board
 * is read on every alarm, and channels make alarms routine, so the same
 * message sitting there all morning must not look like a string of new
 * overwrites. Past the limit inside the rolling window the board is yielded:
 * something else clearly wants it, and fighting over a wall is worse than
 * going quiet.
 *
 * Until this instance has posted at least once there is nothing of ours to be
 * overwritten, so whatever the board shows is simply unknown.
 */
export function observe(input: Observation): Coexistence {
  const { now, coexistence } = input;
  if (!input.readable) return { ...coexistence, owner: 'unknown', lastCheckedAt: now };
  if (input.idIsOurs || input.layoutIsOurs) return { ...coexistence, owner: 'ours', lastCheckedAt: now };
  if (!input.everPosted) return { ...coexistence, owner: 'unknown', lastCheckedAt: now };

  if (coexistence.owner === 'foreign' && coexistence.lastForeignHash === input.liveHash) {
    return { ...coexistence, lastCheckedAt: now };
  }

  const fresh = now - coexistence.restoreWindowStart > RESTORE_WINDOW_MS;
  const restoreCount = (fresh ? 0 : coexistence.restoreCount) + 1;
  return {
    ...coexistence,
    owner: 'foreign',
    lastForeignAt: now,
    lastForeignHash: input.liveHash,
    lastCheckedAt: now,
    restoreWindowStart: fresh ? now : coexistence.restoreWindowStart,
    restoreCount,
    yielded: restoreCount > MAX_RESTORES_PER_WINDOW,
  };
}

// --- clearing ------------------------------------------------------------------

/**
 * Why an agent may not blank the board right now, or null if it may.
 * The owner is never refused: it is their wall.
 */
export function clearRefusal(input: {
  now: number;
  settings: BoardSettings;
  postedToday: number;
  coexistence: Coexistence;
}): string | null {
  const { now, settings, coexistence } = input;
  if (settings.paused) return 'Board is paused by the user. Do not retry.';
  if (inQuietHours(now, settings.quietStart, settings.quietEnd, settings.timezone)) {
    return `Quiet hours until ${settings.quietEnd}. Clearing the board flips every flap, which is not a quiet thing to do. Do not retry.`;
  }
  if (settings.dailyCap > 0 && input.postedToday >= settings.dailyCap) {
    return `Daily cap of ${settings.dailyCap} reached. Do not retry until tomorrow.`;
  }
  if (coexistence.manuallyYielded || coexistence.yielded) {
    return 'Board is yielded. Reclaim it before writing to it.';
  }
  return null;
}
