/**
 * The one Durable Object behind a deployment.
 *
 * It is the board arbiter (queue, pacing, quiet hours, coexistence) plus the
 * small amount of state a single-owner server needs around it: the owner
 * password, owner sessions, and the OAuth clients and access tokens that let
 * an AI assistant post. Everything a deployment stores lives in this object.
 *
 * Only the Worker in this same script can call these methods, and it decides
 * who the caller is before it does: owner routes check the session cookie,
 * the MCP endpoint checks the bearer token.
 */

import { BoardArbiter, DEFAULT_API_BASE, DEFAULT_AUTH_HEADER } from './arbiter/arbiter.js';
import { AuthStore, type RegisteredClient, type TokenInfo } from './auth/store.js';
import type { ChannelDefinition, SettingField } from './channels/define.js';
import { CHANNELS } from './channels/registry.js';
import { readSettings, runChannel, type StoredSettings } from './channels/runner.js';
import { nextRun } from './channels/schedule.js';
import { isNewer, RELEASE_URL, verifyRelease, VERSION, type ReleaseNotice } from './release.js';
import { MAX_BUNDLE_BYTES, parseBundle } from './update/bundle.js';
import { install, listAccounts, looksLikeThisWorker, readDeployed, type CloudflareAccess } from './update/cloudflare.js';
import {
  hashPassword,
  passwordNeedsRehash,
  scrub,
  mintToken,
  s256,
  sha256Hex,
  timingSafeEqual,
  verifyPassword,
  type PasswordRecord,
} from './crypto.js';
import { FLAGSHIP, NOTE } from './core/fit/layout.js';
import type { BoardSettings, Caller, Env, Scope, WriteRecord } from './types.js';
import { probeBoard } from './board/client.js';

const ADMIN = { scope: 'admin' } as const;
const AGENT = { scope: 'agent' } as const;

/** Wrong passwords allowed before each further attempt has to wait. */
const FREE_LOGIN_ATTEMPTS = 5;
const LOGIN_WAIT_MS = 60_000;

/** Everything the arbiter keeps about one connected board, settings aside. */
const BOARD_STATE_KEYS = [
  'identity',
  'queue',
  'snapshot',
  'restoreAt',
  'coexistence',
  'currentFrameHash',
  'knownIds',
  'lastWriteAt',
  'geometryConfirmed',
  'sim:state',
  'sim:refuseWrites',
];

export interface InstanceStatus {
  /** An owner password has been set. */
  claimed: boolean;
  /** A board is connected. */
  connected: boolean;
  /** The setup page is open: unclaimed, or RESET_OWNER is on. */
  setupOpen: boolean;
  /** Setup also asks for the SETUP_TOKEN value. */
  setupTokenRequired: boolean;
  allowSimulated: boolean;
}

export interface OwnerView {
  status: InstanceStatus;
  board: { rows: number; cols: number; simulated: boolean; layout: number[][] } | null;
  state: {
    owner: string;
    yielded: boolean;
    postsToday: number;
    queued: number;
    inQuietHours: boolean;
    restorePending: boolean;
  } | null;
  settings: BoardSettings;
  history: WriteRecord[];
  tokens: TokenInfo[];
  channels: ChannelView[];
  /** The version running here, and a newer one if a signed notice named it. */
  version: string;
  update: ReleaseNotice | null;
  updates: UpdatesView;
}

/** What the owner page shows about updating. Never the token. */
export interface UpdatesView {
  connected: boolean;
  /** The Worker's name at Cloudflare, once connected. */
  scriptName: string | null;
  automatic: boolean;
  /** Whether the newer version can be installed from here. */
  installable: boolean;
  last: { at: number; ok: boolean; message: string } | null;
}

interface UpdateConnection extends CloudflareAccess {
  connectedAt: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Stop trying one version after this many failures in a row. */
const UPDATE_ATTEMPTS = 3;

/** What is stored for one channel. */
interface ChannelState {
  enabled: boolean;
  settings: StoredSettings;
  nextRunAt?: number;
  last?: { at: number; ok: boolean; message: string };
}

/** One channel as the owner page and the MCP tools see it. No secret values. */
export interface ChannelView {
  id: string;
  name: string;
  description: string;
  schedule: string;
  enabled: boolean;
  fields: Array<{ key: string; field: SettingField; value: string | number | boolean | undefined; saved: boolean }>;
  nextRunAt: number | null;
  last: ChannelState['last'] | null;
}

export type LoginResult =
  | { ok: true; session: string }
  | { ok: false; reason: 'wrong' | 'wait' | 'unclaimed'; retryInSeconds?: number };

export class Instance extends BoardArbiter {
  private readonly auth: AuthStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.auth = new AuthStore(ctx.storage.sql);
  }

  // --- status ---------------------------------------------------------------

  async status(): Promise<InstanceStatus> {
    const claimed = (await this.ctx.storage.get<PasswordRecord>('owner')) !== undefined;
    return {
      claimed,
      connected: (await this.identity()) !== null,
      setupOpen: !claimed || this.env.RESET_OWNER === 'true',
      setupTokenRequired: (this.env.SETUP_TOKEN ?? '') !== '',
      allowSimulated: this.env.ALLOW_SIMULATED_BOARDS === 'true',
    };
  }

  // --- the owner ------------------------------------------------------------

  /**
   * Set the owner password. Works once: the first visitor to a fresh
   * deployment claims it, and after that this refuses unless the deployer has
   * set RESET_OWNER, which only someone with the Cloudflare account can do.
   */
  async claim(
    password: string,
    setupToken = '',
  ): Promise<{ ok: true; session: string } | { ok: false; reason: 'closed' | 'token' }> {
    if (!(await this.status()).setupOpen) return { ok: false, reason: 'closed' };
    const expected = this.env.SETUP_TOKEN ?? '';
    if (expected !== '' && !timingSafeEqual(await sha256Hex(setupToken), await sha256Hex(expected))) {
      return { ok: false, reason: 'token' };
    }
    const record = await hashPassword(password);
    // Re-check after the slow hash: two first visitors must not both win.
    if (!(await this.status()).setupOpen) return { ok: false, reason: 'closed' };

    await this.ctx.storage.put('owner', record);
    await this.ctx.storage.delete('loginFailures');
    this.auth.deleteAllSessions();
    return { ok: true, session: await this.startSession() };
  }

  async login(password: string): Promise<LoginResult> {
    const record = await this.ctx.storage.get<PasswordRecord>('owner');
    if (!record) return { ok: false, reason: 'unclaimed' };

    const now = Date.now();
    const failures = (await this.ctx.storage.get<{ count: number; last: number }>('loginFailures')) ?? {
      count: 0,
      last: 0,
    };
    // After a few misses every further guess has to wait a minute. A guess
    // made during the wait is refused without being checked, so the wait
    // cannot be extended by hammering and the owner is never locked out for
    // longer than that minute.
    if (failures.count >= FREE_LOGIN_ATTEMPTS && now < failures.last + LOGIN_WAIT_MS) {
      return {
        ok: false,
        reason: 'wait',
        retryInSeconds: Math.ceil((failures.last + LOGIN_WAIT_MS - now) / 1000),
      };
    }

    if (!(await verifyPassword(password, record))) {
      await this.ctx.storage.put('loginFailures', { count: failures.count + 1, last: now });
      return { ok: false, reason: 'wrong' };
    }

    await this.ctx.storage.delete('loginFailures');
    // A password stored by an earlier version is stretched again at today's
    // strength, now that the owner has just typed it.
    if (passwordNeedsRehash(record)) await this.ctx.storage.put('owner', await hashPassword(password));
    return { ok: true, session: await this.startSession() };
  }

  /** Replace the password. Every session ends, and a new one is returned. */
  async changePassword(current: string, next: string): Promise<{ ok: true; session: string } | { ok: false }> {
    const record = await this.ctx.storage.get<PasswordRecord>('owner');
    if (!record || !(await verifyPassword(current, record))) return { ok: false };
    await this.ctx.storage.put('owner', await hashPassword(next));
    this.auth.deleteAllSessions();
    return { ok: true, session: await this.startSession() };
  }

  private async startSession(): Promise<string> {
    const session = mintToken('vps');
    this.auth.createSession(await sha256Hex(session), Date.now());
    return session;
  }

  async checkSession(session: string): Promise<boolean> {
    return this.auth.sessionValid(await sha256Hex(session), Date.now());
  }

  async logout(session: string): Promise<void> {
    this.auth.deleteSession(await sha256Hex(session));
  }

  // --- the board connection -------------------------------------------------

  async connectBoard(input: {
    key?: string;
    simulated?: 'flagship' | 'note';
    /** The owner's timezone, used only if no settings exist yet. */
    timezone?: string;
  }): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
    const defaults =
      input.timezone && isTimezone(input.timezone) ? { timezone: input.timezone } : undefined;

    if (input.simulated) {
      if (this.env.ALLOW_SIMULATED_BOARDS !== 'true') {
        return { ok: false, message: 'Simulated boards are turned off on this deployment.' };
      }
      const geometry = input.simulated === 'note' ? NOTE : FLAGSHIP;
      await this.clearBoardState();
      // A simulated board still carries a credential, so a code path that
      // forgets to pass it along fails here and not only on real hardware.
      await this.initialize(
        { ...geometry, isSimulated: true, credential: `sim_${crypto.randomUUID()}` },
        defaults,
      );
      await this.scheduleChannels(true);
      return { ok: true, message: 'Simulated board connected.' };
    }

    const key = (input.key ?? '').trim();
    if (key.length === 0) return { ok: false, message: 'A Vestaboard API token is required.' };

    const probed = await probeBoard(
      this.env.VESTABOARD_API_BASE ?? DEFAULT_API_BASE,
      this.env.VESTABOARD_AUTH_HEADER ?? DEFAULT_AUTH_HEADER,
      key,
    );
    if (!probed) return { ok: false, message: keyRejectedMessage(key) };

    await this.clearBoardState();
    const identity = { rows: probed.rows, cols: probed.cols, isSimulated: false, credential: key };
    await this.initialize(identity, defaults);

    // The welcome frame is the write-permission check: a token that can read
    // but not write is only discovered by writing.
    const welcome = await this.welcome(identity);
    if (!welcome.accepted && welcome.errorCode === 'token_cannot_write') {
      await this.clearBoardState();
      return {
        ok: false,
        message:
          'That token can read your board but not write to it. In the Vestaboard app, create a new API token with BOTH Read and Write checked, then paste it here.',
      };
    }

    await this.scheduleChannels(true);
    return {
      ok: true,
      message: welcome.accepted
        ? 'Connected. Look at your board: a welcome message is on it, and whatever was there before comes back in ten minutes or when you choose Restore.'
        : `Connected, but the welcome message could not be shown right now: ${welcome.message}`,
    };
  }

  async disconnectBoard(): Promise<void> {
    await this.clearBoardState();
  }

  /** Forget the connected board. Settings and history are kept. */
  private clearBoardState(): Promise<void> {
    return this.serialize(async () => {
      await this.ctx.storage.delete(BOARD_STATE_KEYS);
      await this.ctx.storage.deleteAlarm();
    });
  }

  // --- the owner page -------------------------------------------------------

  async ownerView(): Promise<OwnerView> {
    const status = await this.status();
    const identity = await this.identity();
    const settings = await this.settings();
    const history = (await this.history()).slice(0, 12);
    const tokens = this.auth.listTokens();

    const channels = await this.channelViews();
    // Looked up after the page is built, so a slow answer never holds it up.
    this.ctx.waitUntil(this.checkForRelease(Date.now()));
    const version = VERSION;
    const update = await this.availableUpdate();
    const updates = await this.updatesView(update);

    if (!identity) return { status, board: null, state: null, settings, history, tokens, channels, version, update, updates };

    const [described, rendered, restoreAt] = await Promise.all([
      this.describe(ADMIN) as Promise<{ state: Record<string, unknown> }>,
      this.render(ADMIN) as Promise<{ layout: number[][] }>,
      this.ctx.storage.get<number>('restoreAt'),
    ]);

    return {
      status,
      board: {
        rows: identity.rows,
        cols: identity.cols,
        simulated: identity.isSimulated,
        layout: rendered.layout,
      },
      state: {
        owner: String(described.state.current_owner),
        yielded: described.state.yielded === true,
        postsToday: Number(described.state.posts_today),
        queued: Number(described.state.queued),
        inQuietHours: described.state.in_quiet_hours === true,
        restorePending: restoreAt !== undefined,
      },
      settings,
      history,
      tokens,
      channels,
      version,
      update,
      updates,
    };
  }

  // --- newer versions -------------------------------------------------------

  /** A newer version named by a signed notice, if one has been seen. */
  private async availableUpdate(): Promise<ReleaseNotice | null> {
    const seen = await this.ctx.storage.get<ReleaseNotice>('release:latest');
    return seen && isNewer(seen.version, VERSION) ? seen : null;
  }

  /**
   * At most once a day, fetch the public release notice and keep it if its
   * signatures are good. Sends nothing about this deployment. Never throws:
   * a failed check only means the owner is told a day later.
   */
  private async checkForRelease(now: number): Promise<void> {
    if (this.env.UPDATE_CHECK === 'false') return;
    const checkedAt = (await this.ctx.storage.get<number>('release:checkedAt')) ?? 0;
    if (now - checkedAt < DAY_MS) return;
    await this.ctx.storage.put('release:checkedAt', now);
    try {
      const response = await fetch(RELEASE_URL, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      if (!response.ok) return;
      const text = await response.text();
      if (text.length > 16384) return;
      const notice = await verifyRelease(JSON.parse(text));
      if (notice) await this.ctx.storage.put('release:latest', notice);
    } catch {
      // Offline, not published yet, or not a release document. Try tomorrow.
    }
  }

  // --- installing a newer version -------------------------------------------

  private async updatesView(update: ReleaseNotice | null): Promise<UpdatesView> {
    const connection = await this.ctx.storage.get<UpdateConnection>('update:connection');
    // Something else may have cleared the alarm. Looking at the page puts the daily check back.
    const dueAt = await this.ctx.storage.get<number>('update:nextAutoAt');
    if (dueAt !== undefined) await this.scheduleAlarm(Math.max(dueAt, Date.now() + 1000));
    return {
      connected: connection !== undefined,
      scriptName: connection?.scriptName ?? null,
      automatic: (await this.ctx.storage.get<boolean>('update:automatic')) === true,
      installable: update?.bundle !== undefined,
      last: (await this.ctx.storage.get<{ at: number; ok: boolean; message: string }>('update:last')) ?? null,
    };
  }

  /**
   * Keep a Cloudflare token so this deployment can install newer versions.
   * The token is checked first by reading this Worker with it. It is stored
   * here and never shown again.
   */
  async connectUpdates(input: { token: string; accountId: string; scriptName: string; host: string }): Promise<{ ok: boolean; message: string }> {
    const token = input.token.trim();
    if (token.length < 20 || token.length > 400 || /\s/.test(token)) return { ok: false, message: 'That does not look like a Cloudflare token.' };

    let scriptName = input.scriptName.trim();
    if (scriptName === '' && input.host.endsWith('.workers.dev')) scriptName = input.host.split('.')[0] ?? '';
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(scriptName)) {
      return { ok: false, message: "Type your Worker's name as it appears in the Cloudflare dashboard, then connect again." };
    }

    let candidates: string[];
    const accountId = input.accountId.trim();
    if (accountId !== '') {
      if (!/^[0-9a-f]{32}$/i.test(accountId)) return { ok: false, message: 'A Cloudflare account ID is 32 letters and digits.' };
      candidates = [accountId];
    } else {
      const accounts = await listAccounts(fetch, token);
      if (!accounts.ok) return { ok: false, message: accounts.message };
      candidates = accounts.value.map((a) => a.id);
      if (candidates.length === 0) {
        return { ok: false, message: 'The token works but cannot see your account. Add your Cloudflare account ID below and connect again.' };
      }
    }

    let lastMessage = 'Cloudflare has no Worker by that name in your account.';
    for (const id of candidates.slice(0, 10)) {
      const access: CloudflareAccess = { token, accountId: id, scriptName };
      const deployed = await readDeployed(fetch, access);
      if (!deployed.ok) {
        lastMessage = deployed.message;
        continue;
      }
      if (!looksLikeThisWorker(deployed.value)) {
        lastMessage = 'The Worker Cloudflare found under that name is not this VestaPilot.';
        continue;
      }
      await this.ctx.storage.put<UpdateConnection>('update:connection', { ...access, connectedAt: Date.now() });
      await this.ctx.storage.delete('update:last');
      return { ok: true, message: 'Connected. This VestaPilot can now install newer versions.' };
    }
    return { ok: false, message: lastMessage };
  }

  /** Forget the token. Delete the token at Cloudflare as well to end its access there. */
  async disconnectUpdates(): Promise<void> {
    await this.ctx.storage.delete(['update:connection', 'update:automatic', 'update:nextAutoAt', 'update:last', 'update:attempts']);
  }

  async setAutomaticUpdates(on: boolean): Promise<{ ok: boolean; message: string }> {
    if (on && (await this.ctx.storage.get<UpdateConnection>('update:connection')) === undefined) {
      return { ok: false, message: 'Connect to Cloudflare first.' };
    }
    await this.ctx.storage.put('update:automatic', on);
    if (on) {
      const next = Date.now() + 60_000;
      await this.ctx.storage.put('update:nextAutoAt', next);
      await this.scheduleAlarm(next);
      return { ok: true, message: 'Automatic updates are on. This VestaPilot checks once a day.' };
    }
    await this.ctx.storage.delete('update:nextAutoAt');
    return { ok: true, message: 'Automatic updates are off. The owner page still says when a newer version is out.' };
  }

  /**
   * Install the newer version named by the signed notice. The file is used
   * only if its SHA-256 is the one the notice was signed with. Settings, the
   * board connection and connected assistants are kept.
   */
  async installUpdate(): Promise<{ ok: boolean; message: string }> {
    const result = await this.tryInstall();
    await this.ctx.storage.put('update:last', { at: Date.now(), ok: result.ok, message: result.message.slice(0, 300) });
    return result;
  }

  private async tryInstall(): Promise<{ ok: boolean; message: string }> {
    const connection = await this.ctx.storage.get<UpdateConnection>('update:connection');
    if (!connection) return { ok: false, message: 'Connect to Cloudflare first.' };
    const notice = await this.availableUpdate();
    if (!notice) return { ok: false, message: 'This is already the newest version.' };
    if (!notice.bundle) return { ok: false, message: `Version ${notice.version} cannot be installed from here. Follow "How to update".` };

    let text: string;
    try {
      const response = await fetch(notice.bundle.url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return { ok: false, message: 'The update file could not be downloaded. Try again later.' };
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== notice.bundle.size || bytes.length > MAX_BUNDLE_BYTES) {
        return { ok: false, message: 'The update file is not the size the signed notice says. Nothing was changed.' };
      }
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
      if (!timingSafeEqual(hex, notice.bundle.sha256)) {
        return { ok: false, message: 'The update file does not match the signed notice. Nothing was changed.' };
      }
      text = new TextDecoder().decode(bytes);
    } catch {
      return { ok: false, message: 'The update file could not be downloaded. Try again later.' };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, message: 'The update file is not in the expected form. Nothing was changed.' };
    }
    const bundle = parseBundle(parsed, notice.version);
    if (typeof bundle === 'string') return { ok: false, message: `${bundle} Nothing was changed.` };

    const installed = await install(fetch, connection, bundle);
    if (!installed.ok) return { ok: false, message: installed.message };
    return { ok: true, message: `Version ${notice.version} is installed. Reload this page in a moment.` };
  }

  /** Once a day, when the owner chose automatic updates: look, and install what is new. */
  private async runAutomaticUpdate(now: number): Promise<void> {
    if ((await this.ctx.storage.get<boolean>('update:automatic')) !== true) return;
    const dueAt = (await this.ctx.storage.get<number>('update:nextAutoAt')) ?? 0;
    if (now < dueAt) {
      await this.scheduleAlarm(dueAt);
      return;
    }
    const next = now + DAY_MS;
    await this.ctx.storage.put('update:nextAutoAt', next);
    try {
      await this.ctx.storage.delete('release:checkedAt');
      await this.checkForRelease(now);
      const notice = await this.availableUpdate();
      if (notice?.bundle) {
        const attempts = (await this.ctx.storage.get<{ version: string; count: number }>('update:attempts')) ?? { version: '', count: 0 };
        const count = attempts.version === notice.version ? attempts.count : 0;
        if (count < UPDATE_ATTEMPTS) {
          await this.ctx.storage.put('update:attempts', { version: notice.version, count: count + 1 });
          await this.installUpdate();
        }
      }
    } catch (error) {
      console.error('automatic update failed', error instanceof Error ? scrub(error.message) : 'unknown');
    }
    await this.scheduleAlarm(next);
  }

  // --- channels -------------------------------------------------------------

  private channelState(id: string): Promise<ChannelState | undefined> {
    return this.ctx.storage.get<ChannelState>(`channel:${id}`);
  }

  async channelViews(): Promise<ChannelView[]> {
    const views: ChannelView[] = [];
    for (const channel of CHANNELS) {
      const state = await this.channelState(channel.id);
      views.push({
        id: channel.id,
        name: channel.name,
        description: channel.description,
        schedule: 'every' in channel.schedule ? `every ${channel.schedule.every}` : `daily at ${channel.schedule.at.join(', ')}`,
        enabled: state?.enabled ?? false,
        fields: Object.entries(channel.settings).map(([key, field]) => ({
          key,
          field,
          // A secret is never sent back out, to the page or to an assistant.
          value: field.secret ? undefined : (state?.settings[key] ?? field.default),
          saved: state?.settings[key] !== undefined,
        })),
        nextRunAt: state?.enabled ? (state.nextRunAt ?? null) : null,
        last: state?.last ?? null,
      });
    }
    return views;
  }

  /** Save a channel's settings from the owner page, and turn it on or off. */
  async saveChannel(
    id: string,
    enabled: boolean,
    raw: Record<string, unknown>,
  ): Promise<{ ok: boolean; message: string }> {
    const channel = CHANNELS.find((c) => c.id === id);
    if (!channel) return { ok: false, message: 'No such channel.' };

    const previous = await this.channelState(id);
    const checked = readSettings(channel.settings, raw, previous?.settings);
    if (!checked.ok) return { ok: false, message: `${channel.name}: ${checked.message}` };

    const { timezone } = await this.settings();
    await this.ctx.storage.put<ChannelState>(`channel:${id}`, {
      enabled,
      settings: checked.settings,
      nextRunAt: enabled ? nextRun(channel.schedule, Date.now(), timezone) : undefined,
      last: previous?.last,
    });
    await this.scheduleChannels();
    return { ok: true, message: `${channel.name} ${enabled ? 'is on' : 'saved, and is off'}.` };
  }

  /**
   * Run a channel now, outside its schedule. The owner may run any channel
   * that has settings; an assistant only one the owner has turned on.
   */
  async runChannelNow(id: string, scope: Scope): Promise<{ ok: boolean; message: string }> {
    const channel = CHANNELS.find((c) => c.id === id);
    const state = channel ? await this.channelState(channel.id) : undefined;
    if (!channel) return { ok: false, message: 'No such channel.' };
    if (!state) return { ok: false, message: `${channel.name} has not been set up on the owner page yet.` };
    if (!state.enabled && scope !== 'admin') {
      return { ok: false, message: `${channel.name} is turned off. Only the owner can turn it on.` };
    }
    return this.executeChannel(channel, state, Date.now());
  }

  private async executeChannel(
    channel: ChannelDefinition,
    state: ChannelState,
    now: number,
  ): Promise<{ ok: boolean; message: string }> {
    const identity = await this.identity();
    if (!identity) return { ok: false, message: 'No board is connected.' };
    const settings = await this.settings();

    let outcome: { ok: boolean; message: string };
    if (settings.paused) {
      // No point calling someone's API for a post that cannot happen.
      outcome = { ok: false, message: 'Skipped: the board is paused.' };
    } else {
      const result = await runChannel(channel, state.settings, {
        now,
        timezone: settings.timezone,
        board: { rows: identity.rows, cols: identity.cols },
      });
      if (result.kind === 'nothing') outcome = { ok: true, message: 'Ran. Nothing worth posting right now.' };
      else if (result.kind === 'error') outcome = { ok: false, message: result.message };
      else {
        // Through the same door as an assistant: every limit applies.
        const submitted = await this.submit(AGENT as Caller, result.request);
        outcome = { ok: submitted.accepted, message: submitted.message };
      }
    }

    const latest = (await this.channelState(channel.id)) ?? state;
    await this.ctx.storage.put<ChannelState>(`channel:${channel.id}`, {
      ...latest,
      last: { at: now, ok: outcome.ok, message: outcome.message.slice(0, 300) },
    });
    return outcome;
  }

  /** Run whatever is due, then make sure the alarm will fire for the next. */
  private async runDueChannels(now: number): Promise<void> {
    if (!(await this.identity())) return;
    const { timezone } = await this.settings();

    for (const channel of CHANNELS) {
      const state = await this.channelState(channel.id);
      if (!state?.enabled || state.nextRunAt === undefined || state.nextRunAt > now) continue;
      // Move the schedule on first, so a channel that fails is not retried in
      // a tight loop.
      const next = { ...state, nextRunAt: nextRun(channel.schedule, now, timezone) };
      await this.ctx.storage.put<ChannelState>(`channel:${channel.id}`, next);
      try {
        await this.executeChannel(channel, next, now);
      } catch (error) {
        console.error('channel failed', channel.id, error instanceof Error ? error.message : 'unknown');
      }
    }
    await this.scheduleChannels();
  }

  /** Recompute every enabled channel's next run and set the alarm for the soonest. */
  private async scheduleChannels(recompute = false): Promise<void> {
    const { timezone } = await this.settings();
    const now = Date.now();
    let soonest: number | null = null;

    for (const channel of CHANNELS) {
      const state = await this.channelState(channel.id);
      if (!state?.enabled) continue;
      let at = state.nextRunAt;
      if (at === undefined || recompute) {
        at = nextRun(channel.schedule, now, timezone);
        await this.ctx.storage.put<ChannelState>(`channel:${channel.id}`, { ...state, nextRunAt: at });
      }
      soonest = soonest === null ? at : Math.min(soonest, at);
    }
    if (soonest !== null && (await this.identity())) await this.scheduleAlarm(soonest);
  }

  /** The arbiter drains its queue; then any channel that is due gets its turn. */
  override async alarm(): Promise<void> {
    await super.alarm();
    await this.runDueChannels(Date.now());
    await this.runAutomaticUpdate(Date.now());
  }

  /** A new timezone moves every "at 07:00" schedule. */
  override async updateSettings(caller: Caller, patch: Partial<BoardSettings>): Promise<BoardSettings> {
    const merged = await super.updateSettings(caller, patch);
    if (patch.timezone !== undefined) await this.scheduleChannels(true);
    return merged;
  }

  // --- OAuth for MCP clients ------------------------------------------------

  async registerClient(
    body: Record<string, unknown>,
  ): Promise<RegisteredClient | { error: string; description: string }> {
    const redirectUris = Array.isArray(body.redirect_uris)
      ? (body.redirect_uris as unknown[]).map(String).filter(isAllowedRedirect).slice(0, 10)
      : [];
    if (redirectUris.length === 0) {
      return { error: 'invalid_redirect_uri', description: 'At least one https redirect_uri is required.' };
    }

    const client: RegisteredClient = {
      clientId: mintToken('vpc'),
      clientName: String(body.client_name ?? 'Unnamed client').slice(0, 120),
      redirectUris,
    };
    if (!this.auth.registerClient(client, Date.now())) {
      return { error: 'server_error', description: 'Too many registered clients. Try again tomorrow.' };
    }
    return client;
  }

  async getClient(clientId: string): Promise<RegisteredClient | null> {
    return this.auth.getClient(clientId);
  }

  /** The owner said yes on the consent screen. Returns the one-time code. */
  async approve(grant: { clientId: string; redirectUri: string; codeChallenge: string }): Promise<string> {
    const code = mintToken('vpc');
    this.auth.issueCode(await sha256Hex(code), grant, Date.now());
    return code;
  }

  async exchangeCode(params: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{ accessToken: string } | { error: string; description: string }> {
    // Hash everything first: nothing may be awaited between claiming the code
    // and storing the token.
    const codeHash = await sha256Hex(params.code);
    const challenge = await s256(params.codeVerifier);
    const accessToken = mintToken('vpa');
    const tokenHash = await sha256Hex(accessToken);

    const grant = this.auth.claimCode(codeHash, Date.now());
    if (!grant) {
      return { error: 'invalid_grant', description: 'Authorization code is invalid, expired, or already used.' };
    }
    if (grant.clientId !== params.clientId) {
      return { error: 'invalid_grant', description: 'Code was issued to a different client.' };
    }
    if (grant.redirectUri !== params.redirectUri) {
      return { error: 'invalid_grant', description: 'redirect_uri does not match the authorization request.' };
    }
    if (challenge !== grant.codeChallenge) {
      return { error: 'invalid_grant', description: 'PKCE verification failed.' };
    }

    const client = this.auth.getClient(grant.clientId);
    const stored = this.auth.addToken(
      tokenHash,
      'oauth',
      client?.clientName ?? 'Unknown client',
      grant.clientId,
      Date.now(),
    );
    if (!stored) {
      return { error: 'server_error', description: 'Too many access tokens. Revoke one on the owner page.' };
    }
    return { accessToken };
  }

  /** A token the owner makes by hand, for a client that cannot do OAuth. */
  async createToken(label: string): Promise<string | null> {
    const token = mintToken('vpa');
    const stored = this.auth.addToken(
      await sha256Hex(token),
      'manual',
      label.trim().slice(0, 60) || 'Access token',
      null,
      Date.now(),
    );
    return stored ? token : null;
  }

  async resolveToken(token: string): Promise<boolean> {
    return this.auth.resolveToken(await sha256Hex(token), Date.now());
  }

  async revokeToken(token: string): Promise<boolean> {
    return this.auth.revokeTokenByHash(await sha256Hex(token));
  }

  async revokeTokenById(id: string): Promise<boolean> {
    return this.auth.revokeTokenById(id);
  }
}

export function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function isAllowedRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

function keyRejectedMessage(key: string): string {
  if (/[\s:,]/.test(key)) {
    return 'That looks like an API key and secret pair. VestaPilot needs a Cloud API token, which is a single value with no secret alongside it.';
  }
  if (key.length < 20) {
    return 'That token looks too short. Copy the whole thing from Settings, Advanced Settings, Cloud API in the Vestaboard app.';
  }
  return 'Vestaboard did not accept that token. Tokens are specific to one board, so check it belongs to the board you are connecting, and that both Read and Write were left checked when you created it.';
}
