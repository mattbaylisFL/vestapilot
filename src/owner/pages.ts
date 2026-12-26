/**
 * Every page a person sees: first-run setup, sign-in, the owner page and the
 * OAuth consent screen.
 *
 * Server-rendered strings and plain form posts. No script, no framework, no
 * external request: a self-hosted tool should load nothing from anyone else.
 */

import { decodeChar } from '../core/fit/charset.js';
import { html, type Flash } from '../http.js';
import type { ChannelView, OwnerView } from '../instance.js';
import { tokenTemplateUrl } from '../update/cloudflare.js';

const STYLE = `
:root{--navy:#0B0E14;--slate:#2B3342;--steel:#7A8599;--light:#E6E9EF;--orange:#FFB037;--surface:#141926;--body:#C9D0DC;--green:#4CC38A}
*{box-sizing:border-box}
body{margin:0;background:var(--navy);color:var(--light);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;font-size:15px;line-height:1.5;display:flex;min-height:100vh;align-items:flex-start;justify-content:center;padding:32px 16px}
main{width:100%;max-width:440px}
main.wide{max-width:720px}
.card{background:var(--surface);border:1px solid var(--slate);border-radius:16px;padding:26px 28px;margin-bottom:18px}
.brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:16px;margin-bottom:22px}
.brand .p{color:var(--orange)}
.brand form{margin-left:auto}
h1{font-size:20px;font-weight:700;margin:0 0 8px;letter-spacing:-0.02em}
h2{font-size:16px;font-weight:700;margin:0 0 10px}
p{margin:0 0 14px;color:var(--steel);font-size:14px}
strong{color:var(--light);font-weight:600}
label{display:block;font-size:12.5px;font-weight:600;color:#AEB6C4;margin-bottom:6px}
input,textarea,select{width:100%;background:var(--navy);border:1px solid var(--slate);border-radius:9px;color:var(--light);padding:10px 12px;font-family:inherit;font-size:14px;margin-bottom:14px}
input:focus,textarea:focus{outline:2px solid var(--orange);outline-offset:-1px}
button{background:var(--orange);color:var(--navy);border:none;border-radius:10px;padding:11px 16px;font-family:inherit;font-size:14.5px;font-weight:600;cursor:pointer;width:100%}
button:hover{background:var(--light)}
button.ghost{background:transparent;color:var(--body);border:1px solid var(--slate)}
button.ghost:hover{background:var(--slate);color:var(--light)}
button.small{width:auto;padding:6px 12px;font-size:13px}
.row{display:flex;gap:12px}
.row>*{flex:1}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.actions form{flex:1;min-width:130px}
.err{background:rgba(229,72,77,0.1);border:1px solid rgba(229,72,77,0.45);border-radius:10px;padding:12px 14px;font-size:13.5px;color:#ffb3b5;margin-bottom:16px}
.ok{background:rgba(76,195,138,0.1);border:1px solid rgba(76,195,138,0.4);border-radius:10px;padding:12px 14px;font-size:13.5px;color:var(--body);margin-bottom:16px}
.mono,code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;word-break:break-all}
code{background:var(--navy);border:1px solid var(--slate);border-radius:7px;padding:8px 10px;display:block;margin-bottom:14px;color:var(--light)}
a{color:var(--orange)}
ul,ol{margin:0 0 14px;padding-left:20px;color:var(--body);font-size:13.5px}
li{margin-bottom:6px}
li.no{color:var(--steel)}
table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:6px}
td{padding:8px 6px;border-top:1px solid var(--slate);color:var(--body);vertical-align:top}
td.dim{color:var(--steel);white-space:nowrap}
p.dim{color:var(--steel);font-size:13.5px}
.pill{display:inline-block;border:1px solid var(--slate);border-radius:999px;padding:2px 10px;font-size:12px;color:var(--body);margin:0 6px 6px 0}
.pill.on{border-color:var(--green);color:var(--green)}
.pill.warn{border-color:var(--orange);color:var(--orange)}
.board{background:#05070B;border:1px solid var(--slate);border-radius:10px;padding:12px;margin-bottom:14px;display:grid;gap:3px}
.board span{background:#11151E;border-radius:2px;aspect-ratio:3/4;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;font-size:clamp(8px,2.1vw,17px);color:var(--light)}
details summary{cursor:pointer;font-size:13px;color:var(--orange);margin-bottom:10px}
select{appearance:none}
.check{display:flex;align-items:center;gap:8px;font-weight:400;color:var(--body);font-size:14px;margin-bottom:10px}
.check input{width:auto;margin:0}
`;

const GLYPH = `<img src="/brand/mascot-small.svg" width="30" height="30" alt="">`;

/** Chip codes rendered as the color the physical flap shows. */
const CHIP_COLORS: Record<number, string> = {
  63: '#e5484d',
  64: '#ffb037',
  65: '#ffe629',
  66: '#4cc38a',
  67: '#4c8dff',
  68: '#a04cff',
  69: '#e6e9ef',
  70: '#05070b',
  71: '#7a8599',
};

export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface ShellOptions {
  wide?: boolean;
  status?: number;
  cookies?: string[];
  signedIn?: boolean;
}

function shell(title: string, body: string, options: ShellOptions = {}): Response {
  const signOut = options.signedIn
    ? `<form method="POST" action="/logout"><button class="ghost small" type="submit">Sign out</button></form>`
    : '';
  return html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} - VestaPilot</title>
<link rel="icon" type="image/svg+xml" href="/brand/mascot-small.svg">
<style>${STYLE}</style></head>
<body><main${options.wide ? ' class="wide"' : ''}>
<div class="brand">${GLYPH}<span>Vesta<span class="p">Pilot</span></span>${signOut}</div>
${body}
</main></body></html>`,
    options.status ?? 200,
    options.cookies ?? [],
  );
}

function banner(flash: Flash | null | undefined): string {
  if (!flash) return '';
  return `<div class="${flash.kind === 'err' ? 'err' : 'ok'}">${esc(flash.text)}</div>`;
}

export function errorPage(title: string, detail: string, status = 400): Response {
  return shell(
    'Error',
    `<div class="card"><h1>${esc(title)}</h1><p>${esc(detail)}</p><p><a href="/">Back to VestaPilot</a></p></div>`,
    { status },
  );
}

// --- first run and sign-in ---------------------------------------------------

export function setupPage(resetting: boolean, tokenRequired: boolean, error?: string): Response {
  return shell(
    'Set up',
    `<div class="card"><h1>${resetting ? 'Choose a new owner password' : 'Welcome. Claim this VestaPilot.'}</h1>
<p>${
      resetting
        ? 'Password reset is switched on for this deployment. Remove the RESET_OWNER variable and redeploy once you are done.'
        : 'This deployment has no owner yet. Whoever sets a password here first becomes the owner, so do it now.'
    }</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<form method="POST" action="/setup">
${
      tokenRequired
        ? `<label for="setupToken">Setup token</label>
<input id="setupToken" name="setupToken" type="password" required autocomplete="off">
<p style="margin:-8px 0 14px;font-size:12.5px">The SETUP_TOKEN value set on this Worker.</p>`
        : ''
    }
<label for="password">Owner password</label>
<input id="password" name="password" type="password" required minlength="10" autocomplete="new-password" autofocus>
<label for="confirm">Type it again</label>
<input id="confirm" name="confirm" type="password" required minlength="10" autocomplete="new-password">
<button type="submit">Set password</button>
</form>
<p style="margin:14px 0 0;font-size:12.5px">At least 10 characters. It is stored only as a salted hash, inside your own Cloudflare account.</p></div>`,
  );
}

export function loginPage(next: string, error?: string): Response {
  return shell(
    'Sign in',
    `<div class="card"><h1>Sign in</h1>
<p>Enter the owner password for this VestaPilot.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<form method="POST" action="/login">
<input type="hidden" name="next" value="${esc(next)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" required autocomplete="current-password" autofocus>
<button type="submit">Sign in</button>
</form>
<p style="margin:14px 0 0;font-size:12.5px">Forgotten it? Set the RESET_OWNER variable to "true" on the Worker, then open /setup.</p></div>`,
    { status: error ? 401 : 200 },
  );
}

// --- OAuth consent -----------------------------------------------------------

const OAUTH_FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource', 'response_type'];

function hidden(params: URLSearchParams): string {
  return OAUTH_FIELDS.filter((k) => params.get(k))
    .map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k) as string)}">`)
    .join('');
}

export function oauthParamsFromForm(form: FormData): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of OAUTH_FIELDS) {
    const value = form.get(key);
    if (typeof value === 'string' && value.length > 0) params.set(key, value);
  }
  return params;
}

export function consentPage(params: URLSearchParams, clientName: string, redirectUri: string): Response {
  let host = redirectUri;
  try {
    host = new URL(redirectUri).host;
  } catch {
    /* shown as given */
  }
  return shell(
    'Authorize',
    `<div class="card"><h1>Allow ${esc(clientName)} to post to your board?</h1>
<p>It will be sent back to <strong>${esc(host)}</strong>. Only continue if you started this yourself, a moment ago.</p>
<ul>
<li>Put messages on your board, within the limits you set</li>
<li>See what has been posted, and how much of today's budget is left</li>
<li class="no">Cannot pause your board or change its limits</li>
<li class="no">Cannot read your Vestaboard key</li>
</ul>
<form method="POST" action="/oauth/approve">${hidden(params)}<button type="submit">Allow</button></form>
<form method="POST" action="/oauth/deny" style="margin-top:10px">${hidden(params)}<button type="submit" class="ghost">Cancel</button></form>
<p style="margin:14px 0 0;font-size:12.5px">You can revoke this at any time from the owner page.</p></div>`,
  );
}

// --- the owner page ----------------------------------------------------------

function boardGrid(layout: number[][], isNote: boolean): string {
  const cols = layout[0]?.length ?? 22;
  const cells = layout
    .flat()
    .map((code) => {
      const color = CHIP_COLORS[code];
      if (color) return `<span style="background:${color}"></span>`;
      return `<span>${esc(decodeChar(code, isNote))}</span>`;
    })
    .join('');
  return `<div class="board" style="grid-template-columns:repeat(${cols},1fr)" role="img" aria-label="What is on the board now">${cells}</div>`;
}

function when(at: number | null, timezone: string): string {
  if (at === null) return 'never';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

const KEY_HELP = `<details><summary>Where do I find this?</summary>
<ol>
<li>In the Vestaboard mobile app: Settings, then Advanced Settings, then Cloud API. On web.vestaboard.com it is under Developer.</li>
<li>Create an API token and leave both Read and Write checked. Write is needed to post, Read to notice when something else changes the board.</li>
<li>Copy it right away. Vestaboard shows a token once.</li>
</ol></details>`;

function connectCard(view: OwnerView): string {
  const simulated = view.status.allowSimulated
    ? `<p style="margin-top:14px">No board to hand? This deployment allows a simulated one.</p>
<div class="actions">
<form method="POST" action="/owner/board"><input type="hidden" name="simulated" value="flagship"><button class="ghost" type="submit">Simulate a Flagship</button></form>
<form method="POST" action="/owner/board"><input type="hidden" name="simulated" value="note"><button class="ghost" type="submit">Simulate a Note</button></form>
</div>`
    : '';
  return `<div class="card"><h2>${view.board ? 'Replace the board connection' : 'Step 2: connect your Vestaboard'}</h2>
<p>Paste a Vestaboard Cloud API token. It is stored inside your own Cloudflare account and is never shown again, to you or to any AI.</p>
<form method="POST" action="/owner/board">
<label for="key">Vestaboard API token</label>
<input id="key" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste your token">
<button type="submit">${view.board ? 'Replace' : 'Connect'}</button>
</form>
${KEY_HELP}${simulated}</div>`;
}

function boardCard(view: OwnerView): string {
  const { board, state, settings } = view;
  if (!board || !state) return '';
  const isNote = board.rows === 3;
  const pills = [
    settings.paused ? `<span class="pill warn">Paused</span>` : `<span class="pill on">Posting allowed</span>`,
    state.yielded ? `<span class="pill warn">Yielded to another source</span>` : '',
    state.inQuietHours ? `<span class="pill">Quiet hours now</span>` : '',
    `<span class="pill">${state.postsToday} of ${settings.dailyCap} posts today</span>`,
    state.queued > 0 ? `<span class="pill">${state.queued} queued</span>` : '',
    board.simulated ? `<span class="pill">Simulated ${isNote ? 'Note' : 'Flagship'}</span>` : '',
  ].join('');

  const action = (path: string, label: string, extra = ''): string =>
    `<form method="POST" action="${path}">${extra}<button class="ghost" type="submit">${label}</button></form>`;

  return `<div class="card"><h2>Your board</h2>
${boardGrid(board.layout, isNote)}
<div>${pills}</div>
<div class="actions">
${action('/owner/pause', settings.paused ? 'Resume posting' : 'Pause posting', `<input type="hidden" name="paused" value="${settings.paused ? '0' : '1'}">`)}
${state.yielded ? action('/owner/yield', 'Reclaim the board', '<input type="hidden" name="yielded" value="0">') : action('/owner/yield', 'Yield to other sources', '<input type="hidden" name="yielded" value="1">')}
${state.restorePending ? action('/owner/restore', 'Restore previous content') : ''}
${action('/owner/clear', 'Clear the board')}
${board.simulated ? action('/owner/simulate/foreign', 'Simulate another app writing') : ''}
</div></div>`;
}

function agentCard(origin: string): string {
  return `<div class="card"><h2>Connect an AI assistant</h2>
<p>Everything an assistant needs is this one address. It signs in through this page, so there is no key to hand over. Any assistant that can use a remote MCP server will work.</p>
<code>${esc(origin)}/mcp</code>
<ul>
<li><strong>Claude, for example:</strong> Settings, Connectors, Add custom connector, paste the address.</li>
<li><strong>ChatGPT, for example:</strong> turn on developer mode in the settings, add a custom connector, paste the address.</li>
<li><strong>A command-line agent:</strong> add it as a remote MCP server. In Claude Code that is <span class="mono">claude mcp add --transport http vestapilot ${esc(origin)}/mcp</span></li>
<li><strong>Anything else that speaks MCP:</strong> add it as a streamable HTTP server.</li>
</ul>
<p style="margin:0">Then tell the assistant to read <a href="/skill.md">${esc(origin)}/skill.md</a>. It explains how to post well and how to set up a schedule.</p></div>`;
}

function settingsCard(view: OwnerView): string {
  const s = view.settings;
  return `<div class="card"><h2>Limits</h2>
<p>These are the rules every assistant and channel is held to. Nothing but this page can change them.</p>
<form method="POST" action="/owner/settings">
<div class="row">
<div><label for="quietStart">Quiet hours start</label><input id="quietStart" name="quietStart" type="time" required value="${esc(s.quietStart)}"></div>
<div><label for="quietEnd">Quiet hours end</label><input id="quietEnd" name="quietEnd" type="time" required value="${esc(s.quietEnd)}"></div>
</div>
<div class="row">
<div><label for="timezone">Timezone</label><input id="timezone" name="timezone" type="text" required value="${esc(s.timezone)}" placeholder="America/New_York"></div>
<div><label for="dailyCap">Posts per day</label><input id="dailyCap" name="dailyCap" type="number" min="0" max="100" required value="${s.dailyCap}"></div>
</div>
<label for="dontPostAbout">Topics to stay away from, one per line</label>
<textarea id="dontPostAbout" name="dontPostAbout" rows="3">${esc(s.dontPostAbout.join('\n'))}</textarea>
<button type="submit">Save limits</button>
</form></div>`;
}

function postCard(): string {
  return `<div class="card"><h2>Post something yourself</h2>
<p>Goes through the same fitting, pacing and limits as an assistant's post.</p>
<form method="POST" action="/owner/post">
<label for="headline">Headline</label>
<input id="headline" name="headline" type="text" required maxlength="200" placeholder="DINNER AT 7">
<label for="detail">Detail (optional)</label>
<input id="detail" name="detail" type="text" maxlength="400">
<button type="submit">Post</button>
</form></div>`;
}

function accessCard(view: OwnerView, newToken?: string): string {
  const tz = view.settings.timezone;
  const rows = view.tokens
    .map(
      (t) => `<tr><td>${esc(t.label)}${t.kind === 'manual' ? ' <span class="pill">token</span>' : ''}</td>
<td class="dim">added ${esc(when(t.createdAt, tz))}</td>
<td class="dim">used ${esc(when(t.lastUsedAt, tz))}</td>
<td><form method="POST" action="/owner/tokens/revoke"><input type="hidden" name="id" value="${esc(t.id)}"><button class="ghost small" type="submit">Revoke</button></form></td></tr>`,
    )
    .join('');
  return `<div class="card"><h2>Who can post</h2>
${newToken ? `<div class="ok">New access token. Copy it now, it is not shown again:<br><span class="mono">${esc(newToken)}</span></div>` : ''}
${view.tokens.length > 0 ? `<table>${rows}</table>` : '<p>Nothing is connected yet.</p>'}
<details><summary>Make an access token by hand</summary>
<p>For a client that cannot sign in through the browser. Send it as an Authorization: Bearer header to /mcp.</p>
<form method="POST" action="/owner/tokens">
<label for="label">Name</label>
<input id="label" name="label" type="text" maxlength="60" placeholder="Home server script">
<button type="submit" class="ghost">Create token</button>
</form></details></div>`;
}

function channelField(id: string, entry: ChannelView['fields'][number]): string {
  const { key, field, value, saved } = entry;
  const name = `f_${key}`;
  const dom = `${id}_${key}`;
  const help = field.help ? `<p style="margin:-8px 0 14px;font-size:12.5px">${esc(field.help)}</p>` : '';
  const required = field.required && !(field.secret && saved) ? ' required' : '';

  if (field.type === 'boolean') {
    return `<label class="check"><input type="checkbox" name="${name}"${value === true ? ' checked' : ''}> ${esc(field.label)}</label>${help}`;
  }
  if (field.type === 'select') {
    const options = field.options
      .map((o) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}>${esc(o)}</option>`)
      .join('');
    return `<label for="${dom}">${esc(field.label)}</label><select id="${dom}" name="${name}">${options}</select>${help}`;
  }

  const type = field.secret ? 'password' : field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text';
  const shown = field.secret || value === undefined ? '' : String(value);
  const placeholder = field.secret && saved ? 'Saved. Leave blank to keep it.' : field.type === 'string' ? (field.placeholder ?? '') : '';
  const extra = field.type === 'number' ? ' step="any"' : field.secret ? ' autocomplete="off" spellcheck="false"' : '';
  return `<label for="${dom}">${esc(field.label)}</label><input id="${dom}" name="${name}" type="${type}" value="${esc(shown)}" placeholder="${esc(placeholder)}"${extra}${required}>${help}`;
}

function channelsCard(view: OwnerView): string {
  const tz = view.settings.timezone;
  const items = view.channels
    .map((c) => {
      const last = c.last
        ? `<p style="font-size:12.5px">Last run ${esc(when(c.last.at, tz))}: ${esc(c.last.message)}</p>`
        : '';
      const next = c.nextRunAt ? ` Next run ${esc(when(c.nextRunAt, tz))}.` : '';
      return `<details><summary>${esc(c.name)} <span class="pill${c.enabled ? ' on' : ''}">${c.enabled ? 'on' : 'off'}</span></summary>
<p>${esc(c.description)} Runs ${esc(c.schedule)}.${next}</p>${last}
<form method="POST" action="/owner/channels/save">
<input type="hidden" name="id" value="${esc(c.id)}">
${c.fields.map((f) => channelField(c.id, f)).join('\n')}
<label class="check"><input type="checkbox" name="enabled"${c.enabled ? ' checked' : ''}> Turn this channel on</label>
<button type="submit">Save ${esc(c.name)}</button>
</form>
<form method="POST" action="/owner/channels/run" style="margin:10px 0 18px"><input type="hidden" name="id" value="${esc(c.id)}"><button class="ghost" type="submit">Run it now</button></form>
</details>`;
    })
    .join('\n');
  return `<div class="card"><h2>Channels</h2>
<p>Built-in content that posts on a schedule, in your timezone. Every channel is held to the limits below, and each post counts toward the daily cap, so raise the cap if you turn several on.</p>
${items}</div>`;
}

function passwordCard(): string {
  return `<div class="card"><details><summary>Change the owner password</summary>
<form method="POST" action="/owner/password">
<label for="current">Current password</label>
<input id="current" name="current" type="password" required autocomplete="current-password">
<label for="next">New password</label>
<input id="next" name="next" type="password" required minlength="10" autocomplete="new-password">
<label for="confirmNext">Type it again</label>
<input id="confirmNext" name="confirm" type="password" required minlength="10" autocomplete="new-password">
<button type="submit" class="ghost">Change password</button>
</form></details></div>`;
}

function updateCard(view: OwnerView): string {
  const u = view.updates;
  const newer = view.update;
  const headline = newer
    ? `<p>Version ${esc(newer.version)} is out. You are on ${esc(view.version)}. Updating keeps your settings, your board and your connected assistants.</p>`
    : `<p>You are on version ${esc(view.version)}, the newest this VestaPilot knows of. It looks once a day.</p>`;
  const last = u.last
    ? `<p class="dim">Last update, ${esc(when(u.last.at, view.settings.timezone))}: ${esc(u.last.ok ? 'worked' : 'did not work')}. ${esc(u.last.message)}</p>`
    : '';

  if (!u.connected) {
    const byHand = newer ? `<p><a href="${esc(newer.url)}" rel="noopener noreferrer">How to update by hand</a></p>` : '';
    const form = `<p>To update with one press, or by itself, this VestaPilot needs a Cloudflare token that lets it replace its own program. It is kept inside your own Cloudflare account and never shown again.</p>
<ol>
<li><a href="${esc(tokenTemplateUrl())}" target="_blank" rel="noopener noreferrer">Open Cloudflare's token page</a>. The permission is already filled in. Where it offers the entire account, choose only your VestaPilot Worker instead, so the token can change nothing else. Then press <b>Continue to summary</b> and <b>Create token</b>, and copy the token.</li>
<li>Paste it here.</li>
</ol>
<form method="POST" action="/owner/update/connect">
<label for="cfToken">Cloudflare token</label>
<input id="cfToken" name="token" type="password" required autocomplete="off" spellcheck="false">
<details><summary>If connecting does not work</summary>
<label for="cfAccount">Cloudflare account ID</label>
<input id="cfAccount" name="accountId" type="text" autocomplete="off" spellcheck="false">
<label for="cfScript">Worker name</label>
<input id="cfScript" name="scriptName" type="text" autocomplete="off" spellcheck="false" placeholder="vestapilot">
<p class="dim">Both are shown on your Worker's page in the Cloudflare dashboard.</p>
</details>
<button type="submit">Connect</button>
</form>
<p class="dim" style="margin-top:12px">A token left at "entire account" can change any Worker in your Cloudflare account, so do limit it to this one. You can delete it at Cloudflare at any time.</p>`;
    return `<div class="card"><h2>${newer ? 'A newer version is available' : 'Updates'}</h2>${headline}${byHand}${last}
${newer ? form : `<details><summary>Set up one-press and automatic updates</summary>${form}</details>`}</div>`;
  }

  const now = newer
    ? u.installable
      ? `<form method="POST" action="/owner/update/now"><button type="submit">Update to ${esc(newer.version)} now</button></form>`
      : `<p>This version cannot be installed from here. <a href="${esc(newer.url)}" rel="noopener noreferrer">How to update by hand</a></p>`
    : '';
  return `<div class="card"><h2>${newer ? 'A newer version is available' : 'Updates'}</h2>${headline}${now}${last}
<form method="POST" action="/owner/update/automatic" style="margin-top:14px">
<label class="check"><input type="checkbox" name="automatic"${u.automatic ? ' checked' : ''}> Install new versions automatically, within a day of release</label>
<button type="submit" class="ghost">Save</button>
</form>
<p class="dim">Connected to Cloudflare as the Worker named ${esc(u.scriptName ?? '')}. Only releases signed by the project are installed.</p>
<form method="POST" action="/owner/update/disconnect"><button class="ghost" type="submit">Disconnect from Cloudflare</button></form></div>`;
}

function historyCard(view: OwnerView): string {
  if (view.history.length === 0) return '';
  const rows = view.history
    .map(
      (h) => `<tr><td class="dim">${esc(when(h.at, view.settings.timezone))}</td>
<td>${esc(h.lines.join(' ').replace(/\s+/g, ' ').trim() || '(blank)')}${h.reason ? `<br><span style="color:var(--steel)">${esc(h.reason)}</span>` : ''}</td>
<td class="dim">${esc(h.source)}</td><td class="dim">${esc(h.outcome)}${h.repeats ? ` (${h.repeats} times)` : ''}</td></tr>`,
    )
    .join('');
  return `<div class="card"><h2>Recent activity</h2><table>${rows}</table></div>`;
}

export function ownerPage(
  view: OwnerView,
  origin: string,
  flash: Flash | null,
  cookies: string[],
  newToken?: string,
): Response {
  const connected = view.board !== null;
  const body = [
    banner(flash),
    view.update ? updateCard(view) : '',
    connected ? boardCard(view) : connectCard(view),
    connected ? agentCard(origin) : '',
    connected ? accessCard(view, newToken) : '',
    connected ? channelsCard(view) : '',
    connected ? settingsCard(view) : '',
    connected ? postCard() : '',
    historyCard(view),
    connected
      ? `<div class="card"><details><summary>Board connection</summary>${connectCard(view).replace('<div class="card">', '<div>')}
<form method="POST" action="/owner/board/disconnect" style="margin-top:14px"><button class="ghost" type="submit">Disconnect this board</button></form></details></div>`
      : '',
    view.update ? '' : updateCard(view),
    passwordCard(),
    `<p style="text-align:center;font-size:12.5px;color:var(--steel)">VestaPilot ${esc(view.version)}</p>`,
  ].join('\n');
  return shell('Owner', body, { wide: true, cookies, signedIn: true });
}
