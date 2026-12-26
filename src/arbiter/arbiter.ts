/**
 * BoardArbiter - the Durable Object every write to the board goes through.
 *
 * Nothing else is allowed to call the Vestaboard API, which is what makes the
 * owner's limits hold in fact, and not as conventions a caller can forget.
 *
 * The rules themselves (pacing, the queue, quiet hours, the daily cap,
 * coexistence) are pure functions in policy.ts. This class is the substrate
 * around them: it reads state from storage, asks the policy what to do, talks
 * to the board, and sets the alarm.
 *
 * CONCURRENCY, the thing most likely to be got wrong here. A Durable Object's
 * input gate only closes across ctx.storage operations and synchronous JS. A
 * fetch() to the Vestaboard API is a subrequest, so while one call awaits it the
 * runtime will deliver the next call to this same instance. "One DO per board"
 * therefore provides no serialization by itself for anything that awaits the
 * network. Every public entry point runs inside `serialize()` for that reason -
 * without it, two concurrent notifies both read lastWriteAt, both see the window
 * as clear, and both post, which is the exact double-write the token bucket
 * exists to prevent.
 */

import { DurableObject } from 'cloudflare:workers';


import { decodeLine } from '../core/fit/charset.js';
import { blankFrame, hashFrame, isNoteGeometry, toTextArt, type Frame, type Geometry } from '../core/fit/layout.js';
import { solve, type FitReport } from '../core/fit/solver.js';
import { composeWelcome } from '../core/fit/welcome.js';
import { LiveBoard, SimulatedBoard, type Board, type BoardState } from '../board/client.js';
import { inQuietHours, localTime } from '../core/time.js';
import {
  admit,
  clearRefusal,
  DEFAULT_COEXISTENCE,
  drain,
  enqueue,
  observe,
  WRITE_WINDOW_MS,
  type Coexistence,
  type PendingWrite,
} from './policy.js';
import {
  DEFAULT_SETTINGS,
  type BoardIdentity,
  type BoardOwner,
  type BoardSettings,
  type Caller,
  type Env,
  type NotifyRequest,
  type Scope,
  type Urgency,
  type WriteRecord,
} from '../types.js';

/**
 * The Vestaboard Read/Write API. Overridable with the VESTABOARD_API_BASE and
 * VESTABOARD_AUTH_HEADER variables, because the published docs have named more
 * than one host and header pair over time.
 */
export const DEFAULT_API_BASE = 'https://rw.vestaboard.com';
export const DEFAULT_AUTH_HEADER = 'X-Vestaboard-Read-Write-Key';

/** API calls per minute, counting reads as well as writes. */
const API_CALLS_PER_MINUTE = 60;
const HISTORY_LIMIT = 50;
const KNOWN_IDS_LIMIT = 200;

/**
 * The board can have quiet hours of its OWN, set in the Vestaboard app, and it
 * refuses every write while they are on (423 Locked, {"type":"QuietHours"}).
 *
 * That is the same situation as our own quiet hours, so it gets the same
 * answer: hold the message and post it when the board will take it. It cannot
 * use the same code, because the board never tells us when its quiet hours end
 * or even that it has any - the 423 on the first write is the only signal. So
 * this retries on a fixed interval instead of computing a wake time, and gives
 * up after a bounded number of tries so a board left permanently locked does
 * not accumulate a queue of stale messages forever.
 */
const BOARD_QUIET_RETRY_MS = 20 * 60_000;
const BOARD_QUIET_MAX_ATTEMPTS = 30; // 20 min x 30 is 10 hours, longer than any night.

/**
 * How long the welcome message stays up if nobody confirms it.
 *
 * Generous on purpose. The interactive path restores the instant the user
 * clicks confirm, so this is only the abandoned-tab case - someone closes the
 * setup screen, gets pulled away, never comes back to click anything. Ten
 * minutes is long enough that a person reading it and deciding what to do
 * about it is never raced by an automatic restore, and short enough that a
 * forgotten tab does not leave someone else's board wrong for the rest of the
 * day.
 */
const WELCOME_TTL_SECONDS = 600;

export interface SubmitOutcome {
  accepted: boolean;
  /** HTTP-ish status so both front doors can map it consistently. */
  status: number;
  outcome: WriteRecord['outcome'];
  message: string;
  scheduledFor?: number;
  fitReport?: FitReport;
  framePreview?: string;
  boardMessageId?: string;
  /**
   * The raw cause on failure - `token_cannot_write`, `board_quiet_hours`,
   * `rate_limited_by_board` - alongside `message`, which is prose for a human
   * or an agent. The connect flow needs the raw value: only a permission
   * failure means the credential does not work and the just-created board
   * should be rolled back. Everything else means the board connected fine and
   * merely could not be demonstrated at this exact moment.
   */
  errorCode?: string;
}

export class BoardArbiter extends DurableObject<Env> {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  /**
   * Serialize every public entry point.
   *
   * Deliberately not blockConcurrencyWhile: a thrown validation error inside
   * that helper resets the object, and validation errors are routine here.
   */
  protected serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // --- storage helpers ------------------------------------------------------

  protected async identity(): Promise<BoardIdentity | null> {
    return (await this.ctx.storage.get<BoardIdentity>('identity')) ?? null;
  }

  protected async settings(): Promise<BoardSettings> {
    return (await this.ctx.storage.get<BoardSettings>('settings')) ?? { ...DEFAULT_SETTINGS };
  }

  private async coexistence(): Promise<Coexistence> {
    return (await this.ctx.storage.get<Coexistence>('coexistence')) ?? { ...DEFAULT_COEXISTENCE };
  }

  private async queue(): Promise<PendingWrite[]> {
    return (await this.ctx.storage.get<PendingWrite[]>('queue')) ?? [];
  }

  protected async history(): Promise<WriteRecord[]> {
    return (await this.ctx.storage.get<WriteRecord[]>('history')) ?? [];
  }

  private geometry(identity: BoardIdentity | null): Geometry {
    return { rows: identity?.rows ?? 6, cols: identity?.cols ?? 22 };
  }

  private board(identity: BoardIdentity): Board {
    if (identity.isSimulated) {
      // The credential is handed over even though a simulated board has no use
      // for one, so that a path which forgot to supply it fails HERE, in the
      // suite, rather than only on a wall in someone's house.
      return new SimulatedBoard(this.ctx.storage, this.geometry(identity), identity.credential ?? '');
    }
    return new LiveBoard({
      apiBase: this.env.VESTABOARD_API_BASE ?? DEFAULT_API_BASE,
      authHeader: this.env.VESTABOARD_AUTH_HEADER ?? DEFAULT_AUTH_HEADER,
      credential: identity.credential ?? '',
    });
  }

  /**
   * Read the board, and take the opportunity to correct our idea of its shape.
   *
   * Identity is written once at connect and never refreshed, so a board whose
   * stored geometry is wrong stays wrong forever - every write composes a grid
   * the hardware cannot display, and nothing surfaces an error. That is not
   * hypothetical: every board connected before geometry detection existed is in
   * exactly this state.
   *
   * The layout coming back from a read IS the board's true shape, and we already
   * read for snapshots and coexistence, so converging on the truth costs nothing
   * beyond the comparison. It cannot fix the write that is already in flight -
   * but it means the system heals itself instead of needing a reconnect.
   */
  private async readBoard(identity: BoardIdentity): Promise<BoardState | null> {
    const state = await this.board(identity).read();
    if (!state || !Array.isArray(state.layout) || state.layout.length === 0) return state;

    const rows = state.layout.length;
    const cols = state.layout[0]?.length ?? 0;
    if (cols === 0) return state;

    // Reaching a real board and seeing its layout is the only proof of shape
    // there is, so record that we have it whether or not anything changed.
    await this.ctx.storage.put('geometryConfirmed', true);
    if (rows === identity.rows && cols === identity.cols) return state;

    identity.rows = rows;
    identity.cols = cols;
    await this.ctx.storage.put('identity', identity);

    return state;
  }

  /**
   * Make sure the shape we are about to compose for is the board's real shape.
   *
   * Costs exactly one extra read per board, once, ever - after the first
   * confirmation this is a storage lookup and nothing more. Worth that much
   * because composing at the wrong geometry fails silently: the write is
   * accepted here, the board displays nothing, and no error reaches anyone.
   *
   * Deliberately best-effort. A board we cannot reach is a board we cannot
   * write either, and that failure belongs to the write path where it is
   * reported properly, not to a shape check that would swallow it as "unknown
   * geometry".
   */
  private async confirmGeometry(identity: BoardIdentity): Promise<void> {
    if (identity.isSimulated) return;
    if (await this.ctx.storage.get<boolean>('geometryConfirmed')) return;
    await this.readBoard(identity);
  }

  // --- authorization --------------------------------------------------------

  /**
   * Scope check. An agent credential can write to the board; only the owner
   * can change the rules it is written under.
   *
   * This instance serves one board and one owner, so there is no "which board"
   * question left to answer here. The router decides the scope: `admin` only
   * for a request carrying a valid owner session, `agent` for every bearer
   * token. An access token can therefore never reach an admin-scoped method.
   */
  protected async authorize(caller: Caller, required: Scope = 'agent'): Promise<BoardIdentity> {
    const identity = await this.identity();
    if (!identity) throw new ArbiterError(404, 'board_not_connected', 'No Vestaboard is connected yet.');

    if (required === 'admin' && caller.scope !== 'admin') {
      throw new ArbiterError(
        403,
        'requires_owner',
        'That action needs the board owner. An AI credential can post to this board but cannot change its limits, unpause it, or disconnect it. Do not retry.',
      );
    }

    return identity;
  }

  /** Layer 2 rate limiting: caps all tool calls, not just the ones that write. */
  private async checkApiRate(now: number): Promise<void> {
    const bucketKey = `api:${Math.floor(now / 60_000)}`;
    const count = (await this.ctx.storage.get<number>(bucketKey)) ?? 0;
    if (count >= API_CALLS_PER_MINUTE) {
      throw new ArbiterError(429, 'rate_limited', 'Too many API calls for this board. Slow down.');
    }
    await this.ctx.storage.put(bucketKey, count + 1);
    // Expire the previous minute's bucket rather than accumulating keys forever.
    await this.ctx.storage.delete(`api:${Math.floor(now / 60_000) - 2}`);
  }

  // --- lifecycle ------------------------------------------------------------

  async initialize(identity: BoardIdentity, settings?: Partial<BoardSettings>): Promise<void> {
    return this.serialize(async () => {
      // The Vestaboard key is stored here, beside the board it opens. Cloudflare
      // encrypts Durable Object storage at rest, and this instance has one
      // owner who controls the whole account, so a second key held next to the
      // data would protect nothing.
      await this.ctx.storage.put('identity', identity);
      await this.ctx.storage.delete('geometryConfirmed');
      // The owner's limits outlive any one board connection: replacing the
      // key or reconnecting must not quietly reset them.
      if ((await this.ctx.storage.get('settings')) === undefined) {
        await this.ctx.storage.put('settings', { ...DEFAULT_SETTINGS, ...settings });
      }
      if ((await this.ctx.storage.get('coexistence')) === undefined) {
        await this.ctx.storage.put('coexistence', { ...DEFAULT_COEXISTENCE });
      }
    });
  }

  /**
   * Post the first message a newly-connected board ever sees, and prove the
   * credential actually works in the one way that means anything: something
   * physical happened.
   *
   * Called directly by the connect flow with the identity it just created,
   * the same way `initialize` is - there is no Caller yet, because nothing
   * has approved anyone to act on this board; the connect flow itself IS the
   * approval. `identity.credential` must be the plaintext key.
   *
   * This is also now the ONLY write-permission check at connect time. An
   * earlier version wrote the board's own existing content back to itself as
   * an invisible probe, then this message followed a few hundred milliseconds
   * later - two writes inside the 15s window Vestaboard enforces, so the
   * second nearly always would have been dropped or rate-limited. One write
   * that has to be visible anyway removes the collision by not creating it.
   */
  async welcome(identity: BoardIdentity): Promise<SubmitOutcome> {
    return this.serialize(async () => {
      if (identity.isSimulated) {
        return { accepted: false, status: 200, outcome: 'rejected', message: 'Not applicable to a simulated board.' };
      }

      const now = Date.now();
      const frame = composeWelcome(this.geometry(identity));

      return this.postFrame(
        identity,
        {
          id: crypto.randomUUID(),
          frame,
          frameHash: hashFrame(frame.codes),
          urgency: 'normal',
          ttlSeconds: WELCOME_TTL_SECONDS,
          reason: 'Setup confirmation - restores automatically if not confirmed sooner',
          source: 'owner',
          submittedAt: now,
          eligibleAt: now,
          report: { resolvedAt: 'verbatim', transformations: [], droppedCharacters: [], lossy: false },
        },
        now,
        true,
      );
    });
  }

  /**
   * "Yes, I saw it - give me my board back," fired from the confirm screen
   * rather than waiting for the safety-net TTL.
   *
   * Restoring immediately is only safe once the write window from the welcome
   * post has cleared - Vestaboard accepts one write per 15 seconds, and a
   * restore attempted inside that window is not delayed, it is dropped, which
   * would clear our own record of the pending restore while the wrong frame
   * stays on the wall. So when the window has not cleared yet, this moves the
   * scheduled restore up to the moment it will, instead of leaving the full
   * ten-minute TTL as the only fallback - the person is waiting right now.
   */
  async confirmWelcome(
    caller: Caller,
  ): Promise<{ ok: boolean; message: string; restoredNow: boolean }> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller, 'admin');
      const now = Date.now();

      const snapshot = await this.ctx.storage.get<BoardState>('snapshot');
      if (!snapshot) {
        // Nothing pending: already restored, by the TTL or by an earlier
        // click. Idempotent on purpose - a double-click must not error.
        return { ok: true, message: 'Your board is back to normal.', restoredNow: false };
      }

      const lastWriteAt = (await this.ctx.storage.get<number>('lastWriteAt')) ?? 0;
      const windowClearAt = lastWriteAt + WRITE_WINDOW_MS;

      if (now < windowClearAt) {
        await this.ctx.storage.put('restoreAt', windowClearAt);
        await this.scheduleAlarm(windowClearAt);
        return {
          ok: true,
          message: `Restoring in ${Math.ceil((windowClearAt - now) / 1000)}s - the board only accepts one write every 15 seconds.`,
          restoredNow: false,
        };
      }

      await this.restoreSnapshot(identity, now);
      return { ok: true, message: 'Restored.', restoredNow: true };
    });
  }

  // --- the write path -------------------------------------------------------

  async submit(caller: Caller, request: NotifyRequest): Promise<SubmitOutcome> {
    return this.serialize(async () => {
      const now = Date.now();
      const identity = await this.authorize(caller);
      await this.checkApiRate(now);
      const settings = await this.settings();
      await this.confirmGeometry(identity);
      const geometry = this.geometry(identity);
      const urgency: Urgency = request.urgency ?? 'normal';
      const queue = await this.queue();

      // The rules live in policy.ts. This method gathers the state they need
      // and carries out what they decide.
      const decision = admit({
        now,
        content: {
          headline: request.headline,
          status: request.status,
          metrics: request.metrics,
          detail: request.detail,
        },
        geometry,
        urgency,
        forced: request.forced === true,
        settings,
        postedToday: await this.postedToday(now, settings),
        coexistence: await this.coexistence(),
        currentFrameHash: await this.ctx.storage.get<string>('currentFrameHash'),
        queueLength: queue.length,
        lastWriteAt: (await this.ctx.storage.get<number>('lastWriteAt')) ?? 0,
      });

      if (decision.kind === 'reject') {
        return this.reject(decision.status, 'rejected', decision.message, request, now);
      }
      if (decision.kind === 'unfit') {
        return { accepted: false, status: 422, outcome: 'rejected', message: decision.message };
      }
      if (decision.kind === 'duplicate') {
        return {
          accepted: true,
          status: 200,
          outcome: 'deduped',
          message: 'That frame is already on the board. Nothing to do.',
          fitReport: decision.report,
          framePreview: toTextArt(decision.frame, geometry.cols),
        };
      }

      const pending: PendingWrite = {
        id: crypto.randomUUID(),
        frame: decision.frame,
        frameHash: decision.frameHash,
        urgency,
        dedupeKey: request.dedupeKey,
        ttlSeconds: request.ttlSeconds,
        reason: request.reason,
        source: request.source ?? 'mcp',
        submittedAt: now,
        eligibleAt: decision.eligibleAt,
        report: decision.report,
      };
      const next = enqueue(queue, pending);

      if (decision.postNow) {
        // Superseded entries are dropped from the queue even though this one
        // never waits in it.
        await this.ctx.storage.put('queue', next.filter((item) => item.id !== pending.id));
        return this.postFrame(identity, pending, now, decision.forcedThroughQuiet);
      }

      await this.ctx.storage.put('queue', next);
      await this.scheduleAlarm(decision.scheduledFor);
      await this.record({
        id: pending.id,
        at: now,
        urgency,
        lines: pending.frame.lines,
        reason: request.reason,
        source: pending.source,
        outcome: 'queued',
        detail: `scheduled for ${new Date(decision.scheduledFor).toISOString()}`,
      });

      const held = decision.eligibleAt > now;
      return {
        accepted: true,
        status: 202,
        outcome: held ? 'deferred' : 'queued',
        message: held
          ? `Held until ${new Date(decision.scheduledFor).toISOString()}. It will post itself; do not resend.`
          : 'Queued behind the board write limit. It will post itself; do not resend.',
        scheduledFor: decision.scheduledFor,
        fitReport: decision.report,
        framePreview: toTextArt(pending.frame, geometry.cols),
      };
    });
  }

  private async postedToday(now: number, settings: BoardSettings): Promise<number> {
    const today = localTime(now, settings.timezone).dateKey;
    return (await this.ctx.storage.get<number>(`cap:${today}`)) ?? 0;
  }

  /** Actually write the board. Only ever called from inside serialize(). */
  private async postFrame(
    identity: BoardIdentity,
    pending: PendingWrite,
    now: number,
    forcedThroughQuietHours = false,
  ): Promise<SubmitOutcome> {
    const board = this.board(identity);

    // Snapshot what is there before we overwrite it, so a TTL post can restore.
    if (pending.ttlSeconds !== undefined && pending.ttlSeconds > 0) {
      const before = await this.readBoard(identity);
      if (before) await this.ctx.storage.put('snapshot', before);
    }

    const result = await board.post(pending.frame);

    if (!result.ok) {
      // The board's own quiet hours are a "not yet", not a "no". Holding the
      // message is what this product promises for our quiet hours, and a user
      // who set the schedule on the board instead - which is the more
      // discoverable of the two places - was getting the message thrown away.
      const attempts = (pending.boardQuietAttempts ?? 0) + 1;
      if (result.error === 'board_quiet_hours' && attempts <= BOARD_QUIET_MAX_ATTEMPTS) {
        const retryAt = now + BOARD_QUIET_RETRY_MS;
        const held: PendingWrite = { ...pending, eligibleAt: retryAt, boardQuietAttempts: attempts };
        const queue = await this.queue();
        // Replace rather than append: the alarm drain has already taken this
        // entry off the queue, and a duplicate would post twice once the
        // board unlocks.
        await this.ctx.storage.put('queue', [...queue.filter((q) => q.id !== pending.id), held]);
        await this.scheduleAlarm(retryAt);
        await this.record({
          id: pending.id,
          at: now,
          urgency: pending.urgency,
          lines: pending.frame.lines,
          reason: pending.reason,
          source: pending.source,
          outcome: 'deferred',
          detail: `board quiet hours, retry ${attempts}`,
        });
        return {
          accepted: true,
          status: 202,
          outcome: 'deferred',
          message:
            'The Vestaboard itself is in quiet hours - that is set on the board, in the Vestaboard app, separately from VestaPilot. Holding this and retrying every 20 minutes until it lifts. Do not resend.',
          scheduledFor: retryAt,
          fitReport: pending.report,
          framePreview: toTextArt(pending.frame, this.geometry(identity).cols),
        };
      }

      await this.record({
        id: pending.id,
        at: now,
        urgency: pending.urgency,
        lines: pending.frame.lines,
        reason: pending.reason,
        source: pending.source,
        outcome: 'rejected',
        detail: result.error ?? 'post_failed',
      });
      // Name the likely cause rather than restating that it failed. A
      // read-only token is the one failure a person can actually fix, and it
      // presents exactly like this: connect and geometry both succeed, because
      // both are reads, and the first write is refused.
      const message =
        result.error === 'board_quiet_hours'
          ? `The Vestaboard itself has been refusing every write for ${Math.round((BOARD_QUIET_RETRY_MS * BOARD_QUIET_MAX_ATTEMPTS) / 3_600_000)} hours, so this message is being dropped rather than held any longer. The board has quiet hours of its own, set on the board in the Vestaboard app - separate from VestaPilot's. Turn them off there, or narrow the window.`
          : result.error === 'token_cannot_write'
          ? 'Vestaboard refused the write. The API token is probably missing Write permission - tokens are per board, and Read alone is enough to connect but not to post. Create a new token with BOTH Read and Write checked, then reconnect.'
          : result.error === 'rate_limited_by_board'
            ? 'Vestaboard is rate limiting us. It accepts one message every 15 seconds; try again shortly.'
            : `The board rejected the write (${result.error ?? 'unknown'}).${result.detail ? ' ' + result.detail : ''}`;

      console.log('board write failed', result.status ?? 0, result.error ?? 'unknown', result.detail ?? '');

      return {
        accepted: false,
        // Pass through the statuses a caller can act on differently. A
        // generic 502 tells an agent nothing; 423 means "not now, but the
        // content was fine", which is a different decision entirely.
        status: result.status === 503 || result.status === 423 ? result.status : 502,
        outcome: 'rejected',
        message,
        errorCode: result.error,
        fitReport: pending.report,
      };
    }

    await this.ctx.storage.put('lastWriteAt', now);
    await this.ctx.storage.put('currentFrameHash', pending.frameHash);

    // Remember every id we issue: this is the whole basis of foreign-write
    // detection, since the read gives us no source information.
    if (result.id !== undefined) {
      const known = (await this.ctx.storage.get<string[]>('knownIds')) ?? [];
      known.push(result.id);
      await this.ctx.storage.put('knownIds', known.slice(-KNOWN_IDS_LIMIT));
    }

    const coex = await this.coexistence();
    await this.ctx.storage.put('coexistence', { ...coex, owner: 'ours' as BoardOwner });

    const settings = await this.settings();
    const today = localTime(now, settings.timezone).dateKey;
    const postedToday = (await this.ctx.storage.get<number>(`cap:${today}`)) ?? 0;
    await this.ctx.storage.put(`cap:${today}`, postedToday + 1);

    await this.record({
      id: pending.id,
      at: now,
      urgency: pending.urgency,
      lines: pending.frame.lines,
      reason: pending.reason,
      source: pending.source,
      boardMessageId: result.id,
      outcome: 'posted',
      detail: forcedThroughQuietHours ? 'forced through quiet hours' : undefined,
    });

    // A TTL post restores the previous frame once it expires.
    if (pending.ttlSeconds !== undefined && pending.ttlSeconds > 0) {
      await this.ctx.storage.put('restoreAt', now + pending.ttlSeconds * 1000);
      await this.scheduleAlarm(now + pending.ttlSeconds * 1000);
    }

    // If anything is still queued, make sure an alarm exists to drain it.
    const queue = await this.queue();
    if (queue.length > 0) await this.scheduleAlarm(now + WRITE_WINDOW_MS);

    return {
      accepted: true,
      status: 200,
      outcome: 'posted',
      message: 'Posted.',
      fitReport: pending.report,
      framePreview: toTextArt(pending.frame, identity.cols),
      boardMessageId: result.id,
    };
  }

  private async reject(
    status: number,
    outcome: WriteRecord['outcome'],
    message: string,
    request: NotifyRequest,
    now: number,
  ): Promise<SubmitOutcome> {
    await this.record({
      id: crypto.randomUUID(),
      at: now,
      urgency: request.urgency ?? 'normal',
      lines: [request.headline.slice(0, 22)],
      reason: request.reason,
      source: request.source ?? 'mcp',
      outcome: 'rejected',
      detail: message,
    });
    return { accepted: false, status, outcome, message };
  }

  private async record(entry: WriteRecord): Promise<void> {
    const history = await this.history();
    // The same writer refused for the same reason again and again (a channel
    // against a spent cap, an eager assistant) is one line with a count, so
    // refusals cannot push everything useful out of the history.
    const last = history[0];
    if (
      entry.outcome === 'rejected' &&
      last?.outcome === 'rejected' &&
      last.source === entry.source &&
      last.detail === entry.detail
    ) {
      history[0] = { ...entry, repeats: (last.repeats ?? 1) + 1 };
      await this.ctx.storage.put('history', history);
      return;
    }
    history.unshift(entry);
    await this.ctx.storage.put('history', history.slice(0, HISTORY_LIMIT));
  }

  /**
   * Ensure an alarm exists no later than `at`.
   *
   * The staleness check is load-bearing and was missing. `getAlarm()` called
   * from INSIDE the alarm handler still reports the alarm that is currently
   * firing, whose time is by definition in the past. The old guard was
   * `existing === null || existing > at`, so a handler trying to reschedule
   * itself further out saw a non-null, earlier `existing` and silently declined
   * to set anything - and the object simply stopped waking up.
   *
   * That is exactly how the TTL restore died: the first alarm fired inside the
   * board's write window, correctly deferred, failed to re-arm, and the
   * transient frame stayed on the wall permanently. The queue drain never hit
   * it because that path posts inline and never reschedules from within a
   * handler.
   *
   * Treating an alarm at or before now as "not pending" fixes both callers.
   */
  protected async scheduleAlarm(at: number): Promise<void> {
    const now = Date.now();
    const target = Math.max(at, now + 1000);
    const existing = await this.ctx.storage.getAlarm();
    const pending = existing !== null && existing > now;

    if (!pending || existing > target) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  // --- the alarm: drains the queue and polls for foreign writes -------------

  override async alarm(): Promise<void> {
    return this.serialize(async () => {
      const now = Date.now();
      const stored = await this.identity();
      if (!stored) return;

      const identity = stored;

      await this.detectForeignWrite(identity, now);

      // The write window gates EVERYTHING that touches the board, restores
      // included. This check used to sit below the restore, which meant a
      // ttl_seconds under 15 fired a restore inside the window: the board
      // silently drops it, and the transient message it was supposed to clear
      // stays up permanently. Exactly backwards from what a TTL promises.
      const lastWriteAt = (await this.ctx.storage.get<number>('lastWriteAt')) ?? 0;
      const windowClearAt = lastWriteAt + WRITE_WINDOW_MS;
      const restoreAt = await this.ctx.storage.get<number>('restoreAt');
      const restoreDue = restoreAt !== undefined && now >= restoreAt;

      if (now < windowClearAt) {
        // Something is waiting - a restore, a queued write, or both. Come back
        // when the board will actually accept a frame.
        if (restoreDue || (await this.queue()).length > 0) {
          await this.scheduleAlarm(windowClearAt);
        }
        return;
      }

      // A TTL has expired: put back whatever was there before. Ahead of the
      // queue, because the queue's own writes will have snapshotted over it.
      if (restoreDue) {
        await this.restoreSnapshot(identity, now);
        // Restoring consumes the write window, so anything queued waits a turn.
        if ((await this.queue()).length > 0) await this.scheduleAlarm(now + WRITE_WINDOW_MS);
        return;
      }

      const settings = await this.settings();
      const step = drain({
        now,
        queue: await this.queue(),
        settings,
        postedToday: await this.postedToday(now, settings),
        coexistence: await this.coexistence(),
      });

      await this.ctx.storage.put('queue', step.queue);
      for (const item of step.expired) {
        await this.recordDropped(item, now, 'expired in the queue before the board would take it');
      }

      switch (step.action.kind) {
        case 'idle':
          return;
        case 'wait':
        case 'hold':
          await this.scheduleAlarm(step.action.until);
          return;
        case 'drop':
          await this.recordDropped(step.action.item, now, step.action.reason);
          break;
        case 'post':
          await this.postFrame(identity, step.action.item, now);
          break;
      }

      if ((await this.queue()).length > 0) await this.scheduleAlarm(now + WRITE_WINDOW_MS);
    });
  }

  private recordDropped(item: PendingWrite, now: number, detail: string): Promise<void> {
    return this.record({
      id: item.id,
      at: now,
      urgency: item.urgency,
      lines: item.frame.lines,
      reason: item.reason,
      source: item.source,
      outcome: 'rejected',
      detail,
    });
  }

  /** A refusal from clear(), shaped like every other SubmitOutcome. */
  private rejectClear(message: string): SubmitOutcome {
    return { accepted: false, status: 403, outcome: 'rejected', message };
  }

  /**
   * Coexistence detection.
   *
   * The read gives us a layout and an id, and nothing about who wrote it. So we
   * check both: an id we never issued means someone else wrote, and a layout
   * that does not hash to our last frame means the same thing. Two independent
   * signals, because whether the read id even corresponds to the POST id is an
   * undocumented assumption. Using the layout hash
   * as well means the logic is correct either way, so the spike's outcome
   * changes nothing here.
   */
  private async detectForeignWrite(identity: BoardIdentity, now: number): Promise<void> {
    const state = await this.readBoard(identity);
    const known = (await this.ctx.storage.get<string[]>('knownIds')) ?? [];
    const ourHash = await this.ctx.storage.get<string>('currentFrameHash');

    await this.ctx.storage.put(
      'coexistence',
      observe({
        now,
        coexistence: await this.coexistence(),
        readable: state !== null,
        idIsOurs: state?.id !== undefined && known.includes(state.id),
        layoutIsOurs: state !== null && ourHash !== undefined && ourHash === hashFrame(state.layout),
        liveHash: state ? hashFrame(state.layout) : '',
        everPosted: ourHash !== undefined || known.length > 0,
      }),
    );
  }

  private async restoreSnapshot(identity: BoardIdentity, now: number): Promise<void> {
    const snapshot = await this.ctx.storage.get<BoardState>('snapshot');
    if (!snapshot) {
      await this.ctx.storage.delete('restoreAt');
      return;
    }

    const isNote = isNoteGeometry({ rows: identity.rows, cols: identity.cols });
    const frame: Frame = {
      codes: snapshot.layout,
      lines: snapshot.layout.map((row) => decodeLine(row, isNote)),
    };
    const result = await this.board(identity).post(frame);

    if (!result.ok) {
      // Keep the snapshot and try again next window. Deleting it before the
      // post succeeded would strand the board on the transient frame with
      // nothing left to restore to.
      await this.scheduleAlarm(now + WRITE_WINDOW_MS);
      return;
    }

    await this.ctx.storage.delete('snapshot');
    await this.ctx.storage.delete('restoreAt');
    await this.ctx.storage.put('lastWriteAt', now);
    await this.ctx.storage.put('currentFrameHash', hashFrame(snapshot.layout));

    // Remember the restore's own id, or the next coexistence poll reads the
    // board it just wrote as a foreign write.
    if (result.id !== undefined) {
      const known = (await this.ctx.storage.get<string[]>('knownIds')) ?? [];
      known.push(result.id);
      await this.ctx.storage.put('knownIds', known.slice(-KNOWN_IDS_LIMIT));
    }

    await this.record({
      id: crypto.randomUUID(),
      at: now,
      urgency: 'normal',
      lines: frame.lines,
      source: 'arbiter',
      boardMessageId: result.id,
      outcome: 'posted',
      detail: 'restored after ttl expired',
    });
  }

  // --- read side ------------------------------------------------------------

  async describe(caller: Caller, origin = ''): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller);
      await this.checkApiRate(Date.now());

      const [settings, coex, queue, history] = await Promise.all([
        this.settings(),
        this.coexistence(),
        this.queue(),
        this.history(),
      ]);

      const now = Date.now();
      const today = localTime(now, settings.timezone).dateKey;
      const postedToday = (await this.ctx.storage.get<number>(`cap:${today}`)) ?? 0;
      const lastWriteAt = (await this.ctx.storage.get<number>('lastWriteAt')) ?? 0;

      return {
        // A board with nothing in its history is almost always one that was
        // connected moments ago, and this is the exact call an assistant makes
        // to decide whether setup worked. We cannot see whether a recurring
        // task exists - nothing server-side can - so this is phrased as a
        // reminder to check rather than a finding, and it disappears for good
        // the moment anything posts, so it can never nag a working board.
        ...(history.length === 0
          ? {
              setup_reminder:
                'This board has never been posted to. If you have just connected and have not yet created a recurring task, do that now - default to a FIXED prompt (call describe_board, apply restraint, call notify if warranted) rather than one that fetches guidance each run; full text in ' +
                origin +
                '/skill.md. A connected board with nothing scheduled never posts anything on its own. Disregard this if a schedule already exists. ' +
                'A fetch-based variant exists too, opt-in, not default - read "What the fetching option actually trusts" in the same file before offering it, since it trusts more than this token\'s write-scope alone. Separately, ask (do not just do it) whether to note this Vestaboard in your own standing instructions so noteworthy moments during a session get posted too, not only on the schedule - see "Step 3" in the same file.',
            }
          : {}),
        board: {
          geometry: { rows: identity.rows, cols: identity.cols },
          simulated: identity.isSimulated,
        },
        settings: {
          paused: settings.paused,
          quiet_hours: { start: settings.quietStart, end: settings.quietEnd, timezone: settings.timezone },
          daily_cap: settings.dailyCap,
          dont_post_about: settings.dontPostAbout,
        },
        state: {
          in_quiet_hours: inQuietHours(now, settings.quietStart, settings.quietEnd, settings.timezone),
          posts_today: postedToday,
          posts_remaining_today: Math.max(0, settings.dailyCap - postedToday),
          current_owner: coex.owner,
          last_foreign_write_at: coex.lastForeignAt ?? null,
          yielded: coex.yielded || coex.manuallyYielded,
          write_budget_ready_in_ms: Math.max(0, lastWriteAt + WRITE_WINDOW_MS - now),
          queued: queue.length,
        },
        // The point of exposing this: a scheduled heartbeat is a fresh session
        // with no memory of the last one, so it cannot know it already posted
        // twice this hour unless we tell it.
        recent_writes: history.slice(0, 10).map((entry) => ({
          at: new Date(entry.at).toISOString(),
          urgency: entry.urgency,
          outcome: entry.outcome,
          text: entry.lines.join(' ').replace(/\s+/g, ' ').trim(),
          reason: entry.reason ?? null,
          source: entry.source,
        })),
      };
    });
  }

  async preview(caller: Caller, request: NotifyRequest): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller);
      await this.checkApiRate(Date.now());
      const geometry = this.geometry(identity);

      const fit = solve(
        {
          headline: request.headline,
          status: request.status,
          metrics: request.metrics,
          detail: request.detail,
        },
        geometry,
      );

      if (!fit.ok) {
        return { ok: false, reason: fit.reason, message: fit.message, transformations: fit.transformations };
      }

      // Costs no write budget by construction: nothing here touches the board.
      return {
        ok: true,
        preview: toTextArt(fit.frame, geometry.cols),
        lines: fit.frame.lines,
        fit_report: fit.report,
      };
    });
  }

  // --- controls -------------------------------------------------------------

  /** Admin only. These are the limits the agent is measured against. */
  async updateSettings(caller: Caller, patch: Partial<BoardSettings>): Promise<BoardSettings> {
    return this.serialize(async () => {
      await this.authorize(caller, 'admin');
      const settings = await this.settings();
      const merged: BoardSettings = { ...settings, ...patch };
      await this.ctx.storage.put('settings', merged);
      return merged;
    });
  }

  /**
   * Yield and reclaim, with attribution.
   *
   * Yielding is always allowed: giving up the board reduces the caller's own
   * power, so an agent doing it can only ever be safe. Reclaiming is different -
   * it is an escalation - so an agent may only reverse a yield it made itself.
   * Without tracking who yielded, an agent could undo the user's decision to
   * hand the board to something else, which is the same class of bug as
   * unpausing itself.
   */
  async setYield(caller: Caller, yielded: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.authorize(caller, 'agent');
      const scope = caller.scope;
      const coex = await this.coexistence();

      if (!yielded && coex.yieldedBy === 'admin' && scope !== 'admin') {
        throw new ArbiterError(
          403,
          'requires_owner',
          'The board owner yielded this board. Only they can reclaim it. Do not retry.',
        );
      }

      await this.ctx.storage.put('coexistence', {
        ...coex,
        manuallyYielded: yielded,
        yieldedBy: yielded ? scope : undefined,
        // Reclaiming also clears the automatic ping-pong yield: whoever is
        // reclaiming has explicitly asked us to compete for the board again.
        yielded: yielded ? coex.yielded : false,
        restoreCount: yielded ? coex.restoreCount : 0,
      });
    });
  }

  async clear(caller: Caller): Promise<SubmitOutcome> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller);
      const now = Date.now();

      // Clearing is a WRITE, and used to be the one that skipped every rule.
      //
      // It authorized the caller and went straight to postFrame - no pause
      // check, no quiet hours, no cap, no yield. So an agent could blank a
      // paused board, which contradicts the one promise this product makes
      // loudest: the owner page tells the user the switch "acts instantly on our
      // servers, your AI is not consulted and cannot flip it back". A
      // split-flap also CLACKS through every flap to go blank, so clearing at
      // 3am is not a quiet operation.
      //
      // The owner is treated differently from the agent on purpose. Pause,
      // quiet hours and the cap are limits the owner SET; an admin-scoped clear
      // is that same person deciding, at the owner page, to wipe their own
      // board - and they could unpause first anyway, so refusing them adds
      // friction without adding safety. An agent gets no such latitude.
      if (caller.scope !== 'admin') {
        const settings = await this.settings();
        const refusal = clearRefusal({
          now,
          settings,
          postedToday: await this.postedToday(now, settings),
          coexistence: await this.coexistence(),
        });
        if (refusal) return this.rejectClear(refusal);
      }

      const frame = blankFrame(this.geometry(identity));
      return this.postFrame(
        identity,
        {
          id: crypto.randomUUID(),
          frame,
          frameHash: hashFrame(frame.codes),
          urgency: 'normal',
          source: 'owner',
          submittedAt: now,
          eligibleAt: now,
          report: { resolvedAt: 'verbatim', transformations: [], droppedCharacters: [], lossy: false },
        },
        now,
      );
    });
  }

  /** Simulator-only: pretend a third party wrote the board. */
  async injectForeign(caller: Caller, lines: string[]): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller, 'admin');
      if (!identity.isSimulated) {
        throw new ArbiterError(400, 'not_simulated', 'Foreign writes can only be injected on a simulated board.');
      }
      const sim = new SimulatedBoard(this.ctx.storage, this.geometry(identity));
      await sim.injectForeignWrite(lines);
      await this.detectForeignWrite(identity, Date.now());
      const coex = await this.coexistence();
      return { owner: coex.owner, yielded: coex.yielded, restoreCount: coex.restoreCount };
    });
  }

  /**
   * Simulator-only: make the board refuse writes the way real hardware does.
   *
   * `board_quiet_hours` is the interesting one - a real Vestaboard with quiet
   * hours set in its own app returns 423 to every write, and VestaPilot holds
   * the message rather than dropping it. Pass null to clear.
   */
  async simulateRefusal(caller: Caller, error: string | null): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller, 'admin');
      if (!identity.isSimulated) {
        throw new ArbiterError(400, 'not_simulated', 'Write refusal can only be simulated on a simulated board.');
      }
      if (error === null) await this.ctx.storage.delete('sim:refuseWrites');
      else await this.ctx.storage.put('sim:refuseWrites', error);
      return { refusing: error };
    });
  }

  /** Current board contents, for the owner page. */
  async render(caller: Caller): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller);
      const state = await this.readBoard(identity);
      const coex = await this.coexistence();
      const settings = await this.settings();
      return {
        layout: state?.layout ?? blankFrame(this.geometry(identity)).codes,
        owner: coex.owner,
        paused: settings.paused,
        yielded: coex.yielded || coex.manuallyYielded,
      };
    });
  }

  /** Check for a foreign write now, without waiting for the alarm. */
  async tick(caller: Caller): Promise<Record<string, unknown>> {
    return this.serialize(async () => {
      const identity = await this.authorize(caller);
      await this.detectForeignWrite(identity, Date.now());
      const coex = await this.coexistence();
      return { owner: coex.owner, yielded: coex.yielded, restoreCount: coex.restoreCount };
    });
  }

}

/**
 * An authorization or validation refusal raised inside the Durable Object.
 *
 * CROSSING THE RPC BOUNDARY. A Durable Object RPC call does not preserve error
 * subclasses: the caller receives something with the same `message` but not the
 * same prototype, so an `instanceof` check on the other side always fails and
 * any extra fields are gone. That silently turned every in-DO refusal into a
 * 500, which is the worst possible outcome here on two counts - a refusal is a
 * deliberate answer, and a 500 tells
 * an agent to retry where a 403 tells it to stop.
 *
 * So the wire format IS the message, and `parse` reconstructs on the far side.
 * `detail` carries the human-readable half.
 */
export class ArbiterError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;

  constructor(status: number, code: string, detail: string) {
    super(`ARBITER|${status}|${code}|${detail}`);
    this.name = 'ArbiterError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }

  /** Rebuild from anything thrown, local or across RPC. Null if unrelated. */
  static parse(error: unknown): ArbiterError | null {
    if (error instanceof ArbiterError) return error;
    const message = error instanceof Error ? error.message : String(error ?? '');
    const match = /ARBITER\|(\d{3})\|([a-z_]+)\|([\s\S]*)$/.exec(message);
    if (!match) return null;
    return new ArbiterError(Number(match[1]), match[2] as string, match[3] as string);
  }
}

