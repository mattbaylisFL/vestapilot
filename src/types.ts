import type { Metric, Status } from './core/fit/layout.js';
import type { Instance } from './instance.js';

/**
 * Everything the Worker is bound to. One Durable Object namespace and the
 * static assets, nothing else: no database, no queue, no secret.
 *
 * The three variables are all optional. A fresh deployment runs with none set.
 */
export interface Env {
  ASSETS: Fetcher;
  INSTANCE: DurableObjectNamespace<Instance>;

  /** Override the Vestaboard Read/Write API host. */
  VESTABOARD_API_BASE?: string;
  /** Override the header the Vestaboard key is sent in. */
  VESTABOARD_AUTH_HEADER?: string;
  /** "true" offers a simulated board in setup. On in local development. */
  ALLOW_SIMULATED_BOARDS?: string;
  /**
   * "true" reopens the setup page so a forgotten owner password can be
   * replaced. Set it, visit /setup, then remove it and redeploy.
   */
  RESET_OWNER?: string;
  /**
   * Optional. When set, the setup page also asks for this value, so a fresh
   * deployment cannot be claimed by someone who merely found its address.
   */
  SETUP_TOKEN?: string;
  /**
   * "false" stops the once-a-day check for a newer version. The check
   * fetches one public file and sends nothing about this deployment.
   */
  UPDATE_CHECK?: string;
}

export type Urgency = 'ambient' | 'normal' | 'urgent';

/** Who we believe currently "owns" what is displayed on the board. */
export type BoardOwner = 'ours' | 'foreign' | 'unknown';

export interface NotifyRequest {
  headline: string;
  status?: Status;
  metrics?: Metric[];
  detail?: string;
  urgency?: Urgency;
  /** Restore the previous board content after this many seconds. */
  ttlSeconds?: number;
  /** Pending writes sharing a key collapse to the most recent. */
  dedupeKey?: string;
  /** Bypass quiet hours. Only honored with urgency "urgent". */
  forced?: boolean;
  /** Why the agent decided this was worth posting. Shown in the history. */
  reason?: string;
  /** Which front door this came through. */
  source?: 'mcp' | 'owner' | 'channel';
}

export interface BoardSettings {
  paused: boolean;
  /** "HH:MM" in the board's timezone. */
  quietStart: string;
  quietEnd: string;
  timezone: string;
  dailyCap: number;
  /** Free-text topics the agent is told not to post about. */
  dontPostAbout: string[];
}

export const DEFAULT_SETTINGS: BoardSettings = {
  paused: false,
  quietStart: '22:00',
  quietEnd: '07:00',
  timezone: 'America/New_York',
  dailyCap: 12,
  dontPostAbout: [],
};

export interface WriteRecord {
  id: string;
  at: number;
  urgency: Urgency;
  lines: string[];
  reason?: string;
  source: string;
  boardMessageId?: string;
  outcome: 'posted' | 'queued' | 'deduped' | 'deferred' | 'rejected';
  detail?: string;
  /** How many times in a row this same refusal happened. Absent means once. */
  repeats?: number;
}

/**
 * `agent` can post within the limits. `admin` is the owner, who sets them.
 */
export type Scope = 'agent' | 'admin';

/** Who is calling the arbiter. The router sets this, never the caller. */
export interface Caller {
  scope: Scope;
}

/** The connected board. Stored in the Durable Object, key included. */
export interface BoardIdentity {
  rows: number;
  cols: number;
  isSimulated: boolean;
  /** The Vestaboard Read/Write key. Never returned by any route or tool. */
  credential?: string;
}
