/**
 * The only place in the codebase that talks to a physical Vestaboard.
 *
 * Two implementations behind one interface:
 *
 *   LiveBoard      - the real Read/Write API.
 *   SimulatedBoard - an in-Durable-Object board with no hardware behind it.
 *
 * The simulator is not a test double bolted on afterwards; it is a first-class
 * board type. Every part of the pipeline that matters - the arbiter, the fit
 * solver, the coexistence logic, both front doors - is identical for both, so
 * the whole product can be exercised end to end before anyone owns a board or
 * hands over an API key. It is also the only honest way to test the
 * foreign-write path, which on real hardware means waiting for Vestaboard+ to
 * decide to post something.
 */

import { isNoteGeometry, type Frame } from '../core/fit/layout.js';

export interface BoardState {
  /** The grid currently displayed. 6x22 on a Flagship, 3x15 on a Note. */
  layout: number[][];
  /** Vestaboard's id for the current message, when it supplies one. */
  id?: string;
  /** When the current message appeared, in epoch ms. See the note on read(). */
  appeared?: number;
}

export interface PostResult {
  ok: boolean;
  /** Vestaboard's message id for this write, used for coexistence correlation. */
  id?: string;
  created?: number;
  status?: number;
  error?: string;
  /** Vestaboard's own words, so a failure can be acted on rather than guessed at. */
  detail?: string;
}

export interface Board {
  read(): Promise<BoardState | null>;
  post(frame: Frame): Promise<PostResult>;
}

export interface ProbedBoard {
  rows: number;
  cols: number;
  layout: number[][];
}

/**
 * Validate a credential AND learn the board's shape from the same call.
 *
 * Geometry cannot be assumed. A Vestaboard Note is 3x15 and a Flagship is 6x22,
 * the API does not say which you have, and nothing in a key reveals it - but the
 * layout that comes back from a read is exactly the right shape. Posting a 6x22
 * frame to a Note is silently wrong, which is precisely the failure this avoids.
 *
 * This is a READ ONLY. An earlier version also proved write permission here,
 * by posting the board's own current content back to itself - invisible, but
 * a real write, immediately followed by the connect flow's welcome message: two
 * writes inside the 15s window Vestaboard enforces per credential, so the
 * second nearly always lost. Write permission is proven once now, by the one
 * write that already has to happen and already has to be visible - see
 * BoardArbiter.welcome. A key that cannot write still probes fine here and
 * fails, correctly, on that first real write.
 */
export async function probeBoard(
  apiBase: string,
  authHeader: string,
  credential: string,
): Promise<ProbedBoard | null> {
  try {
    const response = await fetch(`${apiBase}/`, { headers: { [authHeader]: credential } });
    if (!response.ok) return null;

    const body = (await response.json()) as {
      currentMessage?: { layout?: string | number[][] };
    };
    const raw = body.currentMessage?.layout;
    if (raw === undefined) return null;

    const layout = typeof raw === 'string' ? (JSON.parse(raw) as number[][]) : raw;
    if (!Array.isArray(layout) || layout.length === 0 || !Array.isArray(layout[0])) return null;

    return { rows: layout.length, cols: layout[0].length, layout };
  } catch {
    return null;
  }
}

export interface LiveBoardConfig {
  apiBase: string;
  authHeader: string;
  credential: string;
}

/**
 * The real board.
 *
 * The read is documented as returning only currentMessage.layout and
 * currentMessage.id. Verified against a live board on 2026-08-02: it also
 * returns **`appeared`**, an epoch-ms timestamp of when the
 * current message went up. Still no source - we never learn WHO wrote it - but
 * knowing WHEN is a signal the design assumed it did not have, and a better one
 * than inferring from polling intervals.
 */
export class LiveBoard implements Board {
  constructor(private readonly config: LiveBoardConfig) {}

  private headers(): HeadersInit {
    return {
      [this.config.authHeader]: this.config.credential,
      'Content-Type': 'application/json',
    };
  }

  async read(): Promise<BoardState | null> {
    try {
      const response = await fetch(`${this.config.apiBase}/`, {
        method: 'GET',
        headers: this.headers(),
      });
      if (!response.ok) return null;

      const body = (await response.json()) as {
        currentMessage?: { layout?: string | number[][]; id?: string; appeared?: number };
      };
      const raw = body.currentMessage?.layout;
      if (raw === undefined) return null;

      // The layout arrives as a JSON-encoded string in some API versions and as
      // a real array in others. Accept both rather than guessing which.
      const layout = typeof raw === 'string' ? (JSON.parse(raw) as number[][]) : raw;
      if (!Array.isArray(layout)) return null;

      return { layout, id: body.currentMessage?.id, appeared: body.currentMessage?.appeared };
    } catch {
      // A read failure must never break the write path. The caller treats a
      // null as "ownership unknown" and errs toward not fighting the board.
      return null;
    }
  }

  async post(frame: Frame): Promise<PostResult> {
    try {
      const response = await fetch(`${this.config.apiBase}/`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ characters: frame.codes }),
      });

      if (!response.ok) {
        // Vestaboard says WHY in the body, and discarding it left every
        // failure looking identical - "the board rejected the write" covers a
        // read-only token, a rate limit and an outage alike, which is useless
        // to someone trying to fix it. Truncated because it is user-visible.
        const detail = (await response.text().catch(() => '')).trim().slice(0, 200);
        return {
          ok: false,
          status: response.status,
          error:
            response.status === 503
              ? 'rate_limited_by_board'
              : response.status === 401 || response.status === 403
                ? 'token_cannot_write'
                : // 423 Locked, {"type":"QuietHours"}. The BOARD has its own
                  // quiet hours, configured on the device, and refuses every
                  // write during them. Nothing to do with our quiet hours, and
                  // undocumented as far as the Read/Write API docs go - found
                  // by a write failing at 18:20 that had succeeded at 17:20.
                  response.status === 423
                  ? 'board_quiet_hours'
                  : `http_${response.status}`,
          detail: detail.length > 0 ? detail : undefined,
        };
      }

      const body = (await response.json()) as { id?: string; created?: number };
      return { ok: true, id: body.id, created: body.created, status: response.status };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'network_error' };
    }
  }
}

/**
 * A board with no hardware behind it.
 *
 * Backed by the owning Durable Object's own storage, so it behaves like a real
 * board across requests: state persists, ids are issued per write, and a
 * simulated "foreign" write can be injected to exercise the coexistence path
 * deterministically instead of waiting on Vestaboard+.
 */
export class SimulatedBoard implements Board {
  /**
   * The simulator takes a credential it has no use for, ON PURPOSE.
   *
   * It ignored the credential entirely, which is exactly why a severe bug went
   * unnoticed through several hundred green assertions: the Durable Object
   * strips the decrypted key before persisting identity (correctly - it has no
   * business holding one across requests), and nothing re-supplied it inside
   * `alarm()`. So on real hardware the queue drain, every TTL restore and every
   * coexistence poll authenticated with an empty string and got a 401, while
   * the whole test suite ran green over simulated boards that never looked.
   *
   * A simulator that accepts what the real thing rejects is not a simulator, it
   * is a way to be confident about the wrong system. This one now refuses an
   * empty credential the way Vestaboard does.
   */
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly geometry: { rows: number; cols: number },
    private readonly credential: string | undefined = undefined,
  ) {}

  /** Mirrors what a real board does with a missing key: refuses, 401. */
  private credentialFailure(): PostResult | null {
    if (this.credential === undefined) return null; // caller opted out of the check
    if (this.credential.length > 0) return null;
    return {
      ok: false,
      status: 401,
      error: 'token_cannot_write',
      detail: 'simulated board received an empty credential',
    };
  }

  async read(): Promise<BoardState> {
    const state = await this.storage.get<BoardState>('sim:state');
    if (state) return state;

    const layout = Array.from({ length: this.geometry.rows }, () =>
      new Array<number>(this.geometry.cols).fill(0),
    );
    return { layout, id: undefined };
  }

  async post(frame: Frame): Promise<PostResult> {
    const noCredential = this.credentialFailure();
    if (noCredential) return noCredential;

    // Refuse exactly the way a real board with its own quiet hours does. The
    // deferral that behavior triggers is on the main write path and was only
    // ever seen on live hardware at night, which is not a thing to leave
    // untested - hence a switch rather than an unreachable branch.
    const refusal = await this.storage.get<string>('sim:refuseWrites');
    if (refusal) {
      return {
        ok: false,
        status: refusal === 'board_quiet_hours' ? 423 : 401,
        error: refusal,
        detail: 'simulated refusal',
      };
    }

    const id = `sim_${crypto.randomUUID()}`;
    const created = Date.now();
    await this.storage.put('sim:state', { layout: frame.codes, id });
    return { ok: true, id, created, status: 200 };
  }

  /**
   * Pretend something else wrote the board - Vestaboard+, the mobile app,
   * anything. This is what makes the coexistence logic testable at all.
   */
  async injectForeignWrite(lines: string[]): Promise<BoardState> {
    const { encodeLine } = await import('../core/fit/charset.js');
    const isNote = isNoteGeometry(this.geometry);
    const layout = Array.from({ length: this.geometry.rows }, (_, r) => {
      const text = (lines[r] ?? '').toUpperCase().slice(0, this.geometry.cols);
      const pad = Math.floor((this.geometry.cols - text.length) / 2);
      return encodeLine(
        (' '.repeat(Math.max(0, pad)) + text).padEnd(this.geometry.cols, ' ').slice(0, this.geometry.cols),
        isNote,
      );
    });

    // A foreign id we have never issued: exactly what a real third-party write
    // looks like to the correlation check.
    const state: BoardState = { layout, id: `foreign_${crypto.randomUUID()}` };
    await this.storage.put('sim:state', state);
    return state;
  }
}
