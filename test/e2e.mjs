// End-to-end proof against a running instance with a simulated board.
//
//   npm run dev          (in one terminal)
//   npm run test:e2e     (in another)
//
// Starts from a fresh, unclaimed deployment and walks the whole life of one:
// claim, connect a board, authorize an assistant over OAuth, post through MCP,
// hit the owner's limits, revoke. Set BASE to point somewhere else.

import { createHash, randomBytes } from 'node:crypto';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const PASSWORD = `e2e-${randomBytes(9).toString('base64url')}`;
let passed = 0;
let cookie = '';

function check(name, condition, detail = '') {
  if (!condition) {
    console.error(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`ok    ${name}`);
}

async function call(path, { method = 'GET', form, json, headers = {}, session = true } = {}) {
  const init = { method, redirect: 'manual', headers: { ...headers } };
  if (session && cookie) init.headers.cookie = cookie;
  if (form) {
    init.body = new URLSearchParams(form);
    init.headers.origin ??= BASE;
  }
  if (json) {
    init.body = JSON.stringify(json);
    init.headers['content-type'] = 'application/json';
  }
  const response = await fetch(BASE + path, init);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: response.status, headers: response.headers, text, body };
}

function keepSession(response) {
  for (const value of response.headers.getSetCookie()) {
    if (value.startsWith('vp_session=')) cookie = value.split(';')[0];
  }
}

async function ownerPage() {
  const first = await call('/');
  const flash = first.headers.getSetCookie().length;
  return { ...first, flash };
}

/** Post an owner form and return the message it flashed back. */
async function ownerPost(path, form) {
  const response = await call(path, { method: 'POST', form });
  const flash = response.headers.getSetCookie().find((c) => c.startsWith('vp_flash='));
  return { status: response.status, flash: flash ? decodeURIComponent(flash.split(';')[0].slice(9)) : '' };
}

let rpcId = 0;
async function mcp(method, params, token) {
  return call('/mcp', {
    method: 'POST',
    json: { jsonrpc: '2.0', id: (rpcId += 1), method, params },
    headers: token ? { authorization: `Bearer ${token}` } : {},
    session: false,
  });
}

async function tool(name, args, token) {
  const response = await mcp('tools/call', { name, arguments: args }, token);
  const result = response.body?.result;
  return { status: response.status, isError: result?.isError, data: result ? JSON.parse(result.content[0].text) : null };
}

// --- a fresh deployment ------------------------------------------------------

check('health', (await call('/health')).body?.ok === true);

const fresh = await call('/');
check('unclaimed instance sends the visitor to setup', fresh.status === 303 && fresh.headers.get('location') === '/setup');

const init = await mcp('initialize', { protocolVersion: '2025-06-18' });
check('MCP initialize needs no token', init.body?.result?.serverInfo?.name === 'vestapilot');
check('MCP instructions carry this deployment address', init.body.result.instructions.includes(`${BASE}/skill.md`));
check('MCP lists eight tools', (await mcp('tools/list')).body?.result?.tools?.length === 8);

const noToken = await mcp('tools/call', { name: 'describe_board', arguments: {} });
check(
  'a tool call without a token is a 401 that points at OAuth discovery',
  noToken.status === 401 && (noToken.headers.get('www-authenticate') ?? '').includes('/.well-known/oauth-protected-resource'),
);
check('a made-up token is refused', (await mcp('tools/call', { name: 'describe_board', arguments: {} }, 'vpa_nope')).status === 401);

// --- claim -------------------------------------------------------------------

check('short password refused', (await call('/setup', { method: 'POST', form: { password: 'short', confirm: 'short' } })).text.includes('at least 10'));
check(
  'mismatched password refused',
  (await call('/setup', { method: 'POST', form: { password: PASSWORD, confirm: `${PASSWORD}x` } })).text.includes('not the same'),
);

const claim = await call('/setup', { method: 'POST', form: { password: PASSWORD, confirm: PASSWORD } });
keepSession(claim);
check('first visitor claims the instance', claim.status === 303 && cookie.startsWith('vp_session='));
check('session cookie is HttpOnly and SameSite=Lax', /HttpOnly; SameSite=Lax/.test(claim.headers.getSetCookie().join(' ')));

const second = await call('/setup', { method: 'POST', form: { password: 'someone-else-1', confirm: 'someone-else-1' }, session: false });
check('setup is closed once claimed', second.status === 303 && second.headers.get('location') === '/');
check(
  'the second visitor did not replace the password',
  (await call('/login', { method: 'POST', form: { password: 'someone-else-1' }, session: false })).status === 401,
);

check('owner page needs a session', (await call('/', { session: false })).headers.get('location') === '/login');
check(
  'a form post from another site is refused',
  (await call('/owner/pause', { method: 'POST', form: { paused: '1' }, headers: { origin: 'https://evil.example' } })).status === 403,
);
check(
  'the browser-set Sec-Fetch-Site header is believed over Origin',
  (await call('/owner/pause', { method: 'POST', form: { paused: '1' }, headers: { 'sec-fetch-site': 'cross-site' } })).status === 403,
);
// A browser sends "Origin: null" on a same-origin form post under some
// referrer policies. That must still work, which Sec-Fetch-Site makes safe.
const nullOrigin = await call('/owner/pause', {
  method: 'POST',
  form: { paused: '0' },
  headers: { origin: 'null', 'sec-fetch-site': 'same-origin' },
});
check('a same-origin browser post is accepted', nullOrigin.status === 303);
check('pages ask browsers to keep Origin on same-site posts', (await call('/')).headers.get('referrer-policy') === 'same-origin');
check('owner page shows the connect step', (await call('/')).text.includes('Step 2: connect your Vestaboard'));

// --- connect a board ---------------------------------------------------------

const connected = await ownerPost('/owner/board', { simulated: 'flagship' });
check('simulated board connects', connected.flash.startsWith('ok:'), connected.flash);
const page = await call('/');
check('owner page shows the board and the MCP address', page.text.includes('Your board') && page.text.includes(`${BASE}/mcp`));
check('owner page sends a strict content security policy', (page.headers.get('content-security-policy') ?? '').includes("default-src 'none'"));
check('owner page contains no script', !/<script/i.test(page.text));

const skill = await call('/skill.md', { session: false });
check('skill.md is served with the address filled in', skill.status === 200 && skill.text.includes(`${BASE}/mcp`) && !skill.text.includes('{{ORIGIN}}'));

// --- OAuth -------------------------------------------------------------------

const meta = (await call('/.well-known/oauth-authorization-server', { session: false })).body;
check('authorization server metadata', meta.issuer === BASE && meta.code_challenge_methods_supported[0] === 'S256');
const resource = (await call('/.well-known/oauth-protected-resource', { session: false })).body;
check('protected resource metadata', resource.resource === `${BASE}/mcp`);

const REDIRECT = 'https://client.example/callback';
check(
  'registration needs an https redirect',
  (await call('/oauth/register', { method: 'POST', json: { redirect_uris: ['http://evil.example/cb'] }, session: false })).status === 400,
);
const client = (await call('/oauth/register', { method: 'POST', json: { client_name: 'E2E Assistant', redirect_uris: [REDIRECT] }, session: false })).body;
check('client registers', client.client_id.startsWith('vpc_'));

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const authParams = {
  response_type: 'code',
  client_id: client.client_id,
  redirect_uri: REDIRECT,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'xyz',
};
const authQuery = new URLSearchParams(authParams).toString();

const anonymous = await call(`/oauth/authorize?${authQuery}`, { session: false });
check('authorize without a session goes to sign-in and comes back', anonymous.status === 303 && anonymous.headers.get('location').startsWith('/login?next=%2Foauth%2Fauthorize'));

const wrongRedirect = await call(`/oauth/authorize?${new URLSearchParams({ ...authParams, redirect_uri: 'https://evil.example/cb' })}`);
check('an unregistered redirect is shown an error, never redirected to', wrongRedirect.status === 400 && wrongRedirect.headers.get('location') === null);
check('PKCE is required', (await call(`/oauth/authorize?${new URLSearchParams({ ...authParams, code_challenge_method: 'plain' })}`)).status === 400);

const consent = await call(`/oauth/authorize?${authQuery}`);
check('owner sees the consent screen naming the client', consent.status === 200 && consent.text.includes('E2E Assistant') && consent.text.includes('client.example'));

check('approve without a session does nothing', (await call('/oauth/approve', { method: 'POST', form: authParams, session: false })).headers.get('location') === '/login');

async function approve() {
  const response = await call('/oauth/approve', { method: 'POST', form: authParams });
  const location = new URL(response.headers.get('location'));
  return { location, code: location.searchParams.get('code') };
}
async function exchange(code, codeVerifier) {
  return call('/oauth/token', {
    method: 'POST',
    form: { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: REDIRECT, code_verifier: codeVerifier },
    session: false,
  });
}

const denied = await call('/oauth/deny', { method: 'POST', form: authParams });
check('deny returns access_denied to the client', new URL(denied.headers.get('location')).searchParams.get('error') === 'access_denied');

const firstGrant = await approve();
check('approve returns a code and the state', firstGrant.location.origin === 'https://client.example' && firstGrant.location.searchParams.get('state') === 'xyz');
check('a wrong PKCE verifier is refused', (await exchange(firstGrant.code, 'not-the-verifier')).body?.error === 'invalid_grant');
check('and the code is spent by that attempt', (await exchange(firstGrant.code, verifier)).body?.error === 'invalid_grant');

const grant = await approve();
const exchanged = await exchange(grant.code, verifier);
const token = exchanged.body?.access_token;
check('code exchanges for an access token', exchanged.status === 200 && token.startsWith('vpa_'));
check('a code cannot be used twice', (await exchange(grant.code, verifier)).body?.error === 'invalid_grant');

// --- posting through MCP -----------------------------------------------------

const described = await tool('describe_board', {}, token);
check('describe_board reports geometry and limits', described.data.board.geometry.cols === 22 && described.data.settings.daily_cap === 12);
check('a new board carries the setup reminder', typeof described.data.setup_reminder === 'string');
check('describe_board never returns the board key', !JSON.stringify(described.data).includes('sim_'));

const preview = await tool('preview', { headline: 'HELLO WORLD' }, token);
check('preview renders without posting', preview.data.ok === true && preview.data.preview.includes('HELLO WORLD'));

// Quiet hours would refuse the post below, so move them away from now first.
const hour = new Date().getUTCHours();
const pad = (n) => String((n + 24) % 24).padStart(2, '0');
const limits = { quietStart: `${pad(hour + 6)}:00`, quietEnd: `${pad(hour + 7)}:00`, timezone: 'UTC', dailyCap: '3', dontPostAbout: 'politics\nspoilers' };
check('limits save', (await ownerPost('/owner/settings', limits)).flash === 'ok:Limits saved.');
check('a bad timezone is refused', (await ownerPost('/owner/settings', { ...limits, timezone: 'Mars/Olympus' })).flash.startsWith('err:'));

const posted = await tool('notify', { headline: 'BUILD PASSED', status: 'ok', reason: 'e2e' }, token);
check('notify posts to the board', posted.data.posted === true, JSON.stringify(posted.data));

const after = await tool('describe_board', {}, token);
check('the post shows in recent writes', after.data.recent_writes[0].text.includes('BUILD PASSED') && after.data.state.posts_today === 1);
check('the owner limits reached the agent', after.data.settings.daily_cap === 3 && after.data.settings.dont_post_about.includes('spoilers'));
check('the owner page shows what is on the board', (await call('/')).text.includes('BUILD PASSED'));
check('the owner page shows its version and no update notice', /VestaPilot \d+\.\d+\.\d+</.test((await call('/')).text) && !(await call('/')).text.includes('A newer version is available'));

const updatesPage = (await call('/')).text;
check('the owner page offers to set up updates and links to the Cloudflare token form', updatesPage.includes('action="/owner/update/connect"') && updatesPage.includes('https://dash.cloudflare.com/?to=/:account/api-tokens'));
check('something that is not a token is refused without calling Cloudflare', (await ownerPost('/owner/update/connect', { token: 'short' })).flash.startsWith('err:That does not look like'));
check('automatic updates need a connection first', (await ownerPost('/owner/update/automatic', { automatic: 'on' })).flash === 'err:Connect to Cloudflare first.');
check('updating needs a connection first', (await ownerPost('/owner/update/now', {})).flash === 'err:Connect to Cloudflare first.');
check('the owner page still shows no way to update without a connection', !(await call('/')).text.includes('action="/owner/update/now"'));

check('pause', (await ownerPost('/owner/pause', { paused: '1' })).flash.startsWith('ok:Paused'));
const whilePaused = await tool('notify', { headline: 'SHOULD NOT POST' }, token);
check('a paused board refuses the agent and says not to retry', whilePaused.isError === true && whilePaused.data.do_not_retry === true);
await tool('notify', { headline: 'SHOULD NOT POST EITHER' }, token);
await tool('notify', { headline: 'NOR THIS' }, token);
const refusals = (await tool('describe_board', {}, token)).data.recent_writes.filter((w) => w.outcome === 'rejected');
check('the same refusal three times in a row is one line of history', refusals.length === 1, JSON.stringify(refusals));
check('the owner page counts the repeats', (await call('/')).text.includes('rejected (3 times)'));
check('resume', (await ownerPost('/owner/pause', { paused: '0' })).flash === 'ok:Posting resumed.');

check('owner yields the board', (await ownerPost('/owner/yield', { yielded: '1' })).flash.startsWith('ok:'));
const reclaim = await tool('reclaim_board', {}, token);
check('an agent cannot reclaim a board the owner yielded', reclaim.isError === true && reclaim.data.error === 'requires_owner', JSON.stringify(reclaim.data));
check('owner reclaims', (await ownerPost('/owner/yield', { yielded: '0' })).flash === 'ok:Reclaimed.');

// --- channels ----------------------------------------------------------------

const listed = await tool('list_channels', {}, token);
check('five channels are listed, all off', listed.data.channels.length === 5 && listed.data.channels.every((c) => c.enabled === false));
check('an agent cannot run a channel the owner has not set up', (await tool('run_channel', { id: 'countdown' }, token)).isError === true);

const target = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
check('a channel refuses bad settings', (await ownerPost('/owner/channels/save', { id: 'countdown', f_label: '', f_date: target, enabled: 'on' })).flash.startsWith('err:Countdown'));
check('the owner turns a channel on', (await ownerPost('/owner/channels/save', { id: 'countdown', f_label: 'LISBON', f_date: target, enabled: 'on' })).flash === 'ok:Countdown is on.');

const scheduled = (await tool('list_channels', {}, token)).data.channels.find((c) => c.id === 'countdown');
check('an enabled channel has a next run', scheduled.enabled === true && Date.parse(scheduled.next_run) > Date.now());

const ran = await tool('run_channel', { id: 'countdown' }, token);
check('an agent can run an enabled channel', ran.isError === false, JSON.stringify(ran.data));
const afterChannel = await tool('describe_board', {}, token);
check(
  'the channel post went through the arbiter and is attributed',
  // Posted, or queued behind the 15 second write window from the post above.
  afterChannel.data.recent_writes[0].source === 'channel' && afterChannel.data.recent_writes[0].text.includes('DAYS') && ['posted', 'queued'].includes(afterChannel.data.recent_writes[0].outcome),
  JSON.stringify(afterChannel.data.recent_writes[0]),
);

await ownerPost('/owner/channels/save', { id: 'calendar', f_url: 'https://calendar.example.org/private-token/basic.ics', f_allDay: 'on' });
const channelPage = (await call('/')).text;
check('a secret channel setting is never shown again', !channelPage.includes('private-token') && channelPage.includes('Saved. Leave blank to keep it.'));
check('and never reaches an assistant', !JSON.stringify((await tool('list_channels', {}, token)).data).includes('private-token'));
check('the owner can run a channel that is off', (await ownerPost('/owner/channels/run', { id: 'quote' })).flash.startsWith('err:Quote of the day has not been set up') );
await ownerPost('/owner/channels/save', { id: 'quote', f_showAuthor: 'on' });
check('a saved but disabled channel runs for the owner only', (await ownerPost('/owner/channels/run', { id: 'quote' })).flash.startsWith('ok:') && (await tool('run_channel', { id: 'quote' }, token)).isError === true);

// --- coexistence -------------------------------------------------------------

check('another source writes to the board', (await ownerPost('/owner/simulate/foreign', {})).flash.includes('now foreign'));
const shared = await tool('describe_board', {}, token);
check('the agent is told the board is not ours right now', shared.data.state.current_owner === 'foreign');
const polite = await tool('notify', { headline: 'CAN WAIT', urgency: 'ambient' }, token);
check('a non-urgent post backs off for the other source', polite.data.outcome === 'deferred' && Date.parse(polite.data.scheduled_for) > Date.now() + 5 * 60_000, JSON.stringify(polite.data));

check('unknown tool', (await tool('change_limits', {}, token)).data.error === 'unknown_tool');

// --- access tokens and revocation --------------------------------------------

const made = await call('/owner/tokens', { method: 'POST', form: { label: 'Script' } });
const manual = /vpa_[A-Za-z0-9_-]+/.exec(made.text)?.[0];
check('a hand-made token is shown once', Boolean(manual));
check('and is not shown again', !(await call('/')).text.includes(manual));
check('the hand-made token works', (await tool('describe_board', {}, manual)).status === 200);

const listing = (await call('/')).text;
check('owner page lists both clients', listing.includes('E2E Assistant') && listing.includes('Script'));
const ids = [...listing.matchAll(/name="id" value="([0-9a-f-]{36})"/g)].map((m) => m[1]);
check('two tokens listed', ids.length === 2);
for (const id of ids) await ownerPost('/owner/tokens/revoke', { id });
check('revoked OAuth token stops working', (await tool('describe_board', {}, token)).status === 401);
check('revoked hand-made token stops working', (await tool('describe_board', {}, manual)).status === 401);

const again = await exchange((await approve()).code, verifier);
await call('/oauth/revoke', { method: 'POST', form: { token: again.body.access_token }, session: false });
check('a client can revoke its own token', (await tool('describe_board', {}, again.body.access_token)).status === 401);

// --- sign out, sign in, disconnect -------------------------------------------

const oldCookie = cookie;
await call('/logout', { method: 'POST', form: {} });
check('signing out ends the session server-side', (await call('/', { headers: { cookie: oldCookie }, session: false })).headers.get('location') === '/login');
cookie = '';
check('wrong password refused', (await call('/login', { method: 'POST', form: { password: 'wrong-password' } })).status === 401);
const login = await call('/login', { method: 'POST', form: { password: PASSWORD, next: `/oauth/authorize?${authQuery}` } });
keepSession(login);
check('sign-in returns to the pending authorization', login.status === 303 && login.headers.get('location').startsWith('/oauth/authorize?'));
check(
  'sign-in never redirects off this deployment',
  (await call('/login', { method: 'POST', form: { password: PASSWORD, next: 'https://evil.example/' } })).headers.get('location') === '/',
);

// --- password change ---------------------------------------------------------

const NEW_PASSWORD = `${PASSWORD}-2`;
check('changing the password needs the current one', (await ownerPost('/owner/password', { current: 'not-it-at-all', next: NEW_PASSWORD, confirm: NEW_PASSWORD })).flash === 'err:That is not the current password.');
const beforeChange = cookie;
const changed = await call('/owner/password', { method: 'POST', form: { current: PASSWORD, next: NEW_PASSWORD, confirm: NEW_PASSWORD } });
keepSession(changed);
check('the password changes and this browser stays signed in', changed.status === 303 && cookie !== beforeChange && (await call('/')).status === 200);
check('every other session is signed out', (await call('/', { headers: { cookie: beforeChange }, session: false })).headers.get('location') === '/login');
check('the old password no longer works', (await call('/login', { method: 'POST', form: { password: PASSWORD }, session: false })).status === 401);
check('the new password works', (await call('/login', { method: 'POST', form: { password: NEW_PASSWORD }, session: false })).status === 303);

check('disconnect', (await ownerPost('/owner/board/disconnect', {})).flash.startsWith('ok:Board disconnected'));
const gone = await call('/');
check('limits survive a disconnect', gone.text.includes('Step 2: connect your Vestaboard'));
await ownerPost('/owner/board', { simulated: 'note' });
const note = await call('/');
check('reconnecting as a Note keeps the saved limits', note.text.includes('Simulated Note') && note.text.includes('value="3"'));

console.log(`\n${passed} checks passed against ${BASE}`);
