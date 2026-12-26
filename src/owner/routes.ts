/**
 * The owner's routes: first-run setup, sign-in, and the forms on the owner
 * page. Every form posts here and is answered with a redirect back to `/`.
 */

import { ArbiterError } from '../arbiter/arbiter.js';
import {
  clearSessionCookie,
  flashCookie,
  instance,
  isOwner,
  readCookie,
  readFlash,
  redirect,
  sameOrigin,
  sessionCookie,
  SESSION_COOKIE,
  type Flash,
} from '../http.js';
import { isTimezone } from '../instance.js';
import type { BoardSettings, Env } from '../types.js';
import { errorPage, loginPage, ownerPage, setupPage } from './pages.js';

const ADMIN = { scope: 'admin' } as const;
const MIN_PASSWORD = 10;

export function isOwnerPath(path: string): boolean {
  return path === '/' || path === '/setup' || path === '/login' || path === '/logout' || path.startsWith('/owner/');
}

/** Only ever send a signed-in owner somewhere on this deployment. */
function safeNext(next: string | null): string {
  return next !== null && (next === '/' || next.startsWith('/oauth/authorize?')) ? next : '/';
}

export async function handleOwner(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const post = request.method === 'POST';
  if (request.method !== 'GET' && !post) return errorPage('Method not allowed', 'Use the forms on the owner page.', 405);
  if (post && !sameOrigin(request)) {
    return errorPage('Request refused', 'That request did not come from this VestaPilot.', 403);
  }

  const stub = instance(env);
  const status = await stub.status();

  if (path === '/setup') {
    if (!status.setupOpen) return redirect('/');
    if (!post) return setupPage(status.claimed, status.setupTokenRequired);
    const form = await request.formData();
    const password = String(form.get('password') ?? '');
    if (password.length < MIN_PASSWORD) {
      return setupPage(status.claimed, status.setupTokenRequired, `Use at least ${MIN_PASSWORD} characters.`);
    }
    if (password !== String(form.get('confirm') ?? '')) {
      return setupPage(status.claimed, status.setupTokenRequired, 'Those two passwords are not the same.');
    }
    const claimed = await stub.claim(password, String(form.get('setupToken') ?? ''));
    if (!claimed.ok) {
      return claimed.reason === 'token'
        ? setupPage(status.claimed, true, 'That is not the setup token for this deployment.')
        : redirect('/login');
    }
    return redirect('/', [sessionCookie(request, claimed.session)]);
  }

  if (!status.claimed) return redirect('/setup');

  if (path === '/login') {
    if (!post) {
      const next = safeNext(url.searchParams.get('next'));
      return (await isOwner(request, env)) ? redirect(next) : loginPage(next);
    }
    const form = await request.formData();
    const next = safeNext(String(form.get('next') ?? '/'));
    const result = await stub.login(String(form.get('password') ?? ''));
    if (result.ok) return redirect(next, [sessionCookie(request, result.session)]);
    return loginPage(
      next,
      result.reason === 'wait'
        ? `Too many wrong passwords. Try again in ${result.retryInSeconds ?? 60} seconds.`
        : 'That is not the owner password.',
    );
  }

  if (path === '/logout' && post) {
    const session = readCookie(request, SESSION_COOKIE);
    if (session) await stub.logout(session);
    return redirect('/login', [clearSessionCookie(request)]);
  }

  if (!(await isOwner(request, env))) {
    return redirect(path === '/' ? '/login' : `/login?next=${encodeURIComponent('/')}`);
  }

  if (path === '/' && !post) {
    const { flash, clear } = readFlash(request);
    return ownerPage(await stub.ownerView(), url.origin, flash, clear);
  }
  if (!post) return redirect('/');

  const form = await request.formData();
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const done = (flash: Flash): Response => redirect('/', [flashCookie(request, flash)]);

  try {
    switch (path) {
      case '/owner/board': {
        const simulated = text('simulated');
        const result = await stub.connectBoard({
          key: text('key'),
          simulated: simulated === 'flagship' || simulated === 'note' ? simulated : undefined,
          timezone: (request.cf?.timezone as string | undefined) ?? undefined,
        });
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/board/disconnect':
        await stub.disconnectBoard();
        return done({ kind: 'ok', text: 'Board disconnected. Your limits and history were kept.' });

      case '/owner/settings': {
        const patch = readSettings(text);
        if (typeof patch === 'string') return done({ kind: 'err', text: patch });
        await stub.updateSettings(ADMIN, patch);
        return done({ kind: 'ok', text: 'Limits saved.' });
      }

      case '/owner/pause': {
        const paused = text('paused') === '1';
        await stub.updateSettings(ADMIN, { paused });
        return done({ kind: 'ok', text: paused ? 'Paused. Nothing will post until you resume.' : 'Posting resumed.' });
      }

      case '/owner/yield': {
        const yielded = text('yielded') === '1';
        await stub.setYield(ADMIN, yielded);
        return done({ kind: 'ok', text: yielded ? 'Yielded to other sources.' : 'Reclaimed.' });
      }

      case '/owner/restore': {
        const result = await stub.confirmWelcome(ADMIN);
        return done({ kind: 'ok', text: result.message });
      }

      case '/owner/clear': {
        const outcome = await stub.clear(ADMIN);
        return done({ kind: outcome.accepted ? 'ok' : 'err', text: outcome.message });
      }

      case '/owner/post': {
        const detail = text('detail');
        const outcome = await stub.submit(ADMIN, {
          headline: text('headline'),
          detail: detail.length > 0 ? detail : undefined,
          urgency: 'normal',
          reason: 'Posted from the owner page',
          source: 'owner',
        });
        return done({ kind: outcome.accepted ? 'ok' : 'err', text: outcome.message });
      }

      case '/owner/channels/save': {
        // Every channel field arrives as f_<key>. A checkbox that is not
        // checked is absent from a form post, so its absence means "off".
        const raw: Record<string, unknown> = {};
        const view = (await stub.channelViews()).find((c) => c.id === text('id'));
        for (const { key, field } of view?.fields ?? []) {
          raw[key] = field.type === 'boolean' ? (form.has(`f_${key}`) ? 'on' : 'off') : text(`f_${key}`);
        }
        const result = await stub.saveChannel(text('id'), form.has('enabled'), raw);
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/channels/run': {
        const result = await stub.runChannelNow(text('id'), 'admin');
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/simulate/foreign': {
        // Simulated boards only: pretend another app wrote to the board, to
        // see coexistence at work without owning two integrations.
        const result = (await stub.injectForeign(ADMIN, ['', '', 'ANOTHER APP', 'WROTE THIS'])) as unknown as { owner: string };
        return done({ kind: 'ok', text: `Another source wrote to the simulated board. The board is now ${result.owner}.` });
      }

      case '/owner/password': {
        const next = String(form.get('next') ?? '');
        if (next.length < MIN_PASSWORD) return done({ kind: 'err', text: `Use at least ${MIN_PASSWORD} characters.` });
        if (next !== String(form.get('confirm') ?? '')) return done({ kind: 'err', text: 'Those two passwords are not the same.' });
        const changed = await stub.changePassword(String(form.get('current') ?? ''), next);
        if (!changed.ok) return done({ kind: 'err', text: 'That is not the current password.' });
        return redirect('/', [
          sessionCookie(request, changed.session),
          flashCookie(request, { kind: 'ok', text: 'Password changed. Every other session was signed out.' }),
        ]);
      }

      case '/owner/tokens': {
        const token = await stub.createToken(text('label'));
        if (!token) return done({ kind: 'err', text: 'Too many access tokens. Revoke one first.' });
        // Shown once, in the response to the post that made it, and never
        // placed in a cookie or a URL.
        return ownerPage(await stub.ownerView(), url.origin, null, [], token);
      }

      case '/owner/update/connect': {
        const result = await stub.connectUpdates({
          token: text('token'),
          accountId: text('accountId'),
          scriptName: text('scriptName'),
          host: url.hostname,
        });
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/update/automatic': {
        const result = await stub.setAutomaticUpdates(text('automatic') === 'on');
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/update/now': {
        const result = await stub.installUpdate();
        return done({ kind: result.ok ? 'ok' : 'err', text: result.message });
      }

      case '/owner/update/disconnect':
        await stub.disconnectUpdates();
        return done({
          kind: 'ok',
          text: 'Disconnected. To end the token itself, delete it in the Cloudflare dashboard under API Tokens.',
        });

      case '/owner/tokens/revoke':
        await stub.revokeTokenById(text('id'));
        return done({ kind: 'ok', text: 'Revoked. That client can no longer post.' });

      default:
        return redirect('/');
    }
  } catch (error) {
    const refusal = ArbiterError.parse(error);
    if (refusal) return done({ kind: 'err', text: refusal.detail });
    throw error;
  }
}

/** Validate the limits form. Returns a message when something is wrong. */
function readSettings(text: (name: string) => string): Partial<BoardSettings> | string {
  const quietStart = text('quietStart');
  const quietEnd = text('quietEnd');
  const timezone = text('timezone');
  const dailyCap = Number(text('dailyCap'));

  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(quietStart) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(quietEnd)) {
    return 'Quiet hours need a start and an end time.';
  }
  if (!isTimezone(timezone)) {
    return 'That timezone is not recognized. Use a name like America/New_York or Europe/London.';
  }
  if (!Number.isInteger(dailyCap) || dailyCap < 0 || dailyCap > 100) {
    return 'Posts per day must be a whole number from 0 to 100.';
  }

  return {
    quietStart,
    quietEnd,
    timezone,
    dailyCap,
    dontPostAbout: text('dontPostAbout')
      .split('\n')
      .map((line) => line.trim().slice(0, 80))
      .filter((line) => line.length > 0)
      .slice(0, 20),
  };
}
