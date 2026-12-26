import { describe, expect, it } from 'vitest';
import {
  admit,
  clearRefusal,
  DEFAULT_COEXISTENCE,
  drain,
  enqueue,
  FOREIGN_BACKOFF_MS,
  MAX_QUEUE_AGE_MS,
  MAX_QUEUE_LENGTH,
  MAX_RESTORES_PER_WINDOW,
  observe,
  RESTORE_WINDOW_MS,
  WRITE_WINDOW_MS,
  type AdmitInput,
  type Coexistence,
  type PendingWrite,
} from '../src/arbiter/policy.js';
import { FLAGSHIP, hashFrame } from '../src/core/fit/layout.js';
import { solve } from '../src/core/fit/solver.js';
import { DEFAULT_SETTINGS, type BoardSettings } from '../src/types.js';

// Noon and 3am UTC on a fixed day. Settings use UTC so quiet hours
// (22:00 to 07:00) are unambiguous: NOON is outside them, NIGHT is inside.
const NOON = Date.UTC(2026, 5, 15, 12, 0, 0);
const NIGHT = Date.UTC(2026, 5, 15, 3, 0, 0);
// Held writes land one minute past the boundary, by design (core/time.ts).
const MORNING = Date.UTC(2026, 5, 15, 7, 1, 0);
const SETTINGS: BoardSettings = { ...DEFAULT_SETTINGS, timezone: 'UTC', dailyCap: 4 };

function input(overrides: Partial<AdmitInput> = {}): AdmitInput {
  return {
    now: NOON,
    content: { headline: 'HELLO' },
    geometry: FLAGSHIP,
    urgency: 'normal',
    forced: false,
    settings: SETTINGS,
    postedToday: 0,
    coexistence: DEFAULT_COEXISTENCE,
    currentFrameHash: undefined,
    queueLength: 0,
    lastWriteAt: 0,
    ...overrides,
  };
}

function pending(overrides: Partial<PendingWrite> = {}): PendingWrite {
  const fit = solve({ headline: overrides.id ?? 'HELLO' }, FLAGSHIP);
  if (!fit.ok) throw new Error('fixture does not fit');
  return {
    id: 'a',
    frame: fit.frame,
    frameHash: hashFrame(fit.frame.codes),
    urgency: 'normal',
    source: 'mcp',
    submittedAt: NOON,
    eligibleAt: NOON,
    report: fit.report,
    ...overrides,
  };
}

describe('admit', () => {
  it('posts at once on an idle board', () => {
    const d = admit(input());
    expect(d.kind).toBe('accept');
    if (d.kind === 'accept') {
      expect(d.postNow).toBe(true);
      expect(d.forcedThroughQuiet).toBe(false);
    }
  });

  it('refuses everything while paused, before even fitting', () => {
    const d = admit(input({ settings: { ...SETTINGS, paused: true }, content: { headline: '' }, urgency: 'urgent', forced: true }));
    expect(d).toMatchObject({ kind: 'reject', status: 403 });
  });

  it('reports unfittable content without spending anything', () => {
    expect(admit(input({ content: { headline: '' } })).kind).toBe('unfit');
  });

  it('enforces the daily cap with no exemption for urgent', () => {
    for (const urgency of ['ambient', 'normal', 'urgent'] as const) {
      const d = admit(input({ postedToday: 4, urgency, forced: true }));
      expect(d).toMatchObject({ kind: 'reject', status: 429 });
    }
    expect(admit(input({ settings: { ...SETTINGS, dailyCap: 0 } }))).toMatchObject({ kind: 'reject', status: 429 });
    expect(admit(input({ postedToday: 3 })).kind).toBe('accept');
  });

  it('rejects a normal post in quiet hours and tells the caller not to retry', () => {
    const d = admit(input({ now: NIGHT }));
    expect(d).toMatchObject({ kind: 'reject', status: 429 });
    if (d.kind === 'reject') expect(d.message).toContain('Do not retry');
  });

  it('holds an ambient post until quiet hours end', () => {
    const d = admit(input({ now: NIGHT, urgency: 'ambient' }));
    expect(d).toMatchObject({ kind: 'accept', postNow: false, eligibleAt: MORNING, scheduledFor: MORNING });
  });

  it('lets only urgent plus forced through quiet hours', () => {
    expect(admit(input({ now: NIGHT, urgency: 'urgent' })).kind).toBe('reject');
    expect(admit(input({ now: NIGHT, urgency: 'normal', forced: true })).kind).toBe('reject');
    expect(admit(input({ now: NIGHT, urgency: 'urgent', forced: true }))).toMatchObject({
      kind: 'accept',
      postNow: true,
      forcedThroughQuiet: true,
    });
  });

  it('refuses a yielded board to everything but urgent', () => {
    for (const flag of ['manuallyYielded', 'yielded'] as const) {
      const coexistence: Coexistence = { ...DEFAULT_COEXISTENCE, [flag]: true };
      expect(admit(input({ coexistence }))).toMatchObject({ kind: 'reject', status: 403 });
      expect(admit(input({ coexistence, urgency: 'urgent' })).kind).toBe('accept');
    }
  });

  it('backs off after a foreign write, but not for urgent', () => {
    const coexistence: Coexistence = { ...DEFAULT_COEXISTENCE, owner: 'foreign', lastForeignAt: NOON - 60_000 };
    const until = NOON - 60_000 + FOREIGN_BACKOFF_MS;
    expect(admit(input({ coexistence }))).toMatchObject({ kind: 'accept', postNow: false, eligibleAt: until });
    expect(admit(input({ coexistence, urgency: 'urgent' }))).toMatchObject({ kind: 'accept', postNow: true });
    const old: Coexistence = { ...coexistence, lastForeignAt: NOON - FOREIGN_BACKOFF_MS - 1 };
    expect(admit(input({ coexistence: old }))).toMatchObject({ postNow: true });
  });

  it('treats the frame already showing as a duplicate', () => {
    const first = admit(input());
    if (first.kind !== 'accept') throw new Error('expected accept');
    expect(admit(input({ currentFrameHash: first.frameHash })).kind).toBe('duplicate');
    // A held copy is not a duplicate: the board may show something else by then.
    expect(admit(input({ now: NIGHT, urgency: 'ambient', currentFrameHash: first.frameHash })).kind).toBe('accept');
  });

  it('refuses when the queue is full', () => {
    expect(admit(input({ queueLength: MAX_QUEUE_LENGTH }))).toMatchObject({ kind: 'reject', status: 429 });
    expect(admit(input({ queueLength: MAX_QUEUE_LENGTH - 1 })).kind).toBe('accept');
  });

  it('queues behind the 15 second write window', () => {
    const d = admit(input({ lastWriteAt: NOON - 5_000 }));
    expect(d).toMatchObject({ kind: 'accept', postNow: false, eligibleAt: NOON, scheduledFor: NOON - 5_000 + WRITE_WINDOW_MS });
    expect(admit(input({ lastWriteAt: NOON - WRITE_WINDOW_MS }))).toMatchObject({ postNow: true });
  });
});

describe('enqueue', () => {
  it('collapses writes that share a dedupe key to the newest', () => {
    const queue = [pending({ id: 'old', dedupeKey: 'weather' }), pending({ id: 'other', dedupeKey: 'build' })];
    const next = enqueue(queue, pending({ id: 'new', dedupeKey: 'weather' }));
    expect(next.map((p) => p.id)).toEqual(['other', 'new']);
  });

  it('collapses identical frames even without a key', () => {
    const same = pending({ id: 'x' });
    const next = enqueue([same], { ...same, id: 'y' });
    expect(next.map((p) => p.id)).toEqual(['y']);
  });

  it('leaves unrelated writes alone', () => {
    expect(enqueue([pending({ id: 'a' })], pending({ id: 'b' }))).toHaveLength(2);
  });
});

describe('drain', () => {
  const base = { now: NOON, settings: SETTINGS, postedToday: 0, coexistence: DEFAULT_COEXISTENCE };

  it('is idle on an empty queue', () => {
    expect(drain({ ...base, queue: [] }).action.kind).toBe('idle');
  });

  it('posts urgent before normal before ambient, oldest first within a level', () => {
    const queue = [
      pending({ id: 'ambient', urgency: 'ambient', submittedAt: NOON - 3000 }),
      pending({ id: 'normal-late', submittedAt: NOON - 1000 }),
      pending({ id: 'normal-early', submittedAt: NOON - 2000 }),
      pending({ id: 'urgent', urgency: 'urgent', submittedAt: NOON - 500 }),
    ];
    const order: string[] = [];
    let step = drain({ ...base, queue });
    while (step.action.kind === 'post') {
      order.push(step.action.item.id);
      step = drain({ ...base, queue: step.queue });
    }
    expect(order).toEqual(['urgent', 'normal-early', 'normal-late', 'ambient']);
    expect(step.action.kind).toBe('idle');
  });

  it('waits for the soonest write that is not due yet', () => {
    const step = drain({ ...base, queue: [pending({ id: 'a', eligibleAt: NOON + 9000 }), pending({ id: 'b', eligibleAt: NOON + 4000 })] });
    expect(step.action).toEqual({ kind: 'wait', until: NOON + 4000 });
    expect(step.queue).toHaveLength(2);
  });

  it('expires writes that waited too long', () => {
    const step = drain({ ...base, queue: [pending({ id: 'stale', submittedAt: NOON - MAX_QUEUE_AGE_MS - 1 }), pending({ id: 'fresh' })] });
    expect(step.expired.map((p) => p.id)).toEqual(['stale']);
    expect(step.action).toMatchObject({ kind: 'post', item: { id: 'fresh' } });
  });

  it('holds a due write when quiet hours have begun, keeping it queued', () => {
    const step = drain({ ...base, now: NIGHT, queue: [pending({ id: 'a', submittedAt: NIGHT - 1000, eligibleAt: NIGHT - 1000 })] });
    expect(step.action).toEqual({ kind: 'hold', until: MORNING });
    expect(step.queue[0]?.eligibleAt).toBe(MORNING);
  });

  it('drops a queued write if the board was paused meanwhile', () => {
    const step = drain({ ...base, settings: { ...SETTINGS, paused: true }, queue: [pending({ id: 'a', urgency: 'urgent' })] });
    expect(step.action).toMatchObject({ kind: 'drop', reason: 'board paused after this was queued' });
    expect(step.queue).toHaveLength(0);
  });

  it('drops a queued write once the daily cap is reached', () => {
    const step = drain({ ...base, postedToday: 4, queue: [pending({ id: 'a', urgency: 'urgent' })] });
    expect(step.action.kind).toBe('drop');
  });

  it('drops a queued write on a yielded board unless it is urgent', () => {
    const coexistence = { ...DEFAULT_COEXISTENCE, yielded: true };
    expect(drain({ ...base, coexistence, queue: [pending({ id: 'a' })] }).action.kind).toBe('drop');
    expect(drain({ ...base, coexistence, queue: [pending({ id: 'a', urgency: 'urgent' })] }).action.kind).toBe('post');
  });
});

describe('observe', () => {
  const seen = (coexistence: Coexistence, now: number, liveHash = 'theirs', extra: Partial<Parameters<typeof observe>[0]> = {}) =>
    observe({ now, coexistence, readable: true, idIsOurs: false, layoutIsOurs: false, liveHash, everPosted: true, ...extra });

  it('marks the board unknown when it cannot be read', () => {
    expect(seen(DEFAULT_COEXISTENCE, NOON, '', { readable: false })).toMatchObject({ owner: 'unknown', lastCheckedAt: NOON });
  });

  it('recognizes our own write by id or by layout', () => {
    expect(seen(DEFAULT_COEXISTENCE, NOON, 'x', { idIsOurs: true }).owner).toBe('ours');
    expect(seen(DEFAULT_COEXISTENCE, NOON, 'x', { layoutIsOurs: true }).owner).toBe('ours');
  });

  it('does not call a board foreign before we have ever written to it', () => {
    const c = seen(DEFAULT_COEXISTENCE, NOON, 'whatever was there', { everPosted: false });
    expect(c).toMatchObject({ owner: 'unknown', restoreCount: 0 });
    expect(c.lastForeignAt).toBeUndefined();
  });

  it('counts one foreign message once, however often it is seen', () => {
    let c = seen(DEFAULT_COEXISTENCE, NOON);
    expect(c).toMatchObject({ owner: 'foreign', restoreCount: 1, lastForeignAt: NOON });
    for (let i = 1; i <= 10; i += 1) c = seen(c, NOON + i * 60_000);
    expect(c).toMatchObject({ owner: 'foreign', restoreCount: 1, lastForeignAt: NOON, yielded: false });
  });

  it('yields after repeated new foreign writes inside the window', () => {
    let c = DEFAULT_COEXISTENCE;
    for (let i = 0; i < MAX_RESTORES_PER_WINDOW; i += 1) {
      c = seen(c, NOON + i * 60_000, `theirs-${i}`);
      expect(c).toMatchObject({ owner: 'foreign', yielded: false });
    }
    c = seen(c, NOON + 10 * 60_000, 'theirs-again');
    expect(c.yielded).toBe(true);
  });

  it('counts the same content again after we took the board back in between', () => {
    let c = seen(DEFAULT_COEXISTENCE, NOON);
    c = seen(c, NOON + 1000, 'ours', { layoutIsOurs: true });
    c = seen(c, NOON + 2000);
    expect(c.restoreCount).toBe(2);
  });

  it('starts counting again once the window has passed', () => {
    let c = DEFAULT_COEXISTENCE;
    for (let i = 0; i < MAX_RESTORES_PER_WINDOW; i += 1) c = seen(c, NOON + i, `theirs-${i}`);
    c = seen(c, NOON + RESTORE_WINDOW_MS + 60_000, 'later');
    expect(c).toMatchObject({ restoreCount: 1, yielded: false });
  });
});

describe('clearRefusal', () => {
  const base = { now: NOON, settings: SETTINGS, postedToday: 0, coexistence: DEFAULT_COEXISTENCE };

  it('allows a clear on an idle board', () => {
    expect(clearRefusal(base)).toBeNull();
  });

  it('refuses when paused, in quiet hours, over the cap, or yielded', () => {
    expect(clearRefusal({ ...base, settings: { ...SETTINGS, paused: true } })).toContain('paused');
    expect(clearRefusal({ ...base, now: NIGHT })).toContain('Quiet hours');
    expect(clearRefusal({ ...base, postedToday: 4 })).toContain('Daily cap');
    expect(clearRefusal({ ...base, coexistence: { ...DEFAULT_COEXISTENCE, manuallyYielded: true } })).toContain('yielded');
  });
});
