# VestaPilot

<p align="center">
  <img src="site/og.png" width="720" alt="VestaPilot: let your AI assistant post to your Vestaboard">
</p>

A small server you host yourself that lets an AI assistant post to your
Vestaboard, and keeps it polite while it does.

You deploy it to your own Cloudflare account, paste your own Vestaboard key
into it once, and connect an AI assistant over MCP. It works with any assistant
or agent that can use a remote MCP server: Claude, ChatGPT and others. The assistant
never sees the key and cannot cross the limits you set: quiet hours, a daily
cap, a pause switch. VestaPilot handles the rest: fitting text to a split-flap
grid, pacing writes to what the board accepts, and staying out of the way when
something else writes to the same board.

It also runs **channels**: small pieces of code that put something useful on
the board on a schedule, such as the weather, a countdown or the next thing on
your calendar. A channel is one folder, and adding one is the easiest way to
contribute.

<p align="center">
  <img src="docs/images/owner-board.png" width="640" alt="The owner page showing the board with the message LEAVE BY 8:40, RAIN AFTER 3PM, and buttons to pause, yield or clear">
  <br>
  <em>The owner page. This one is driving a simulated board, which you can try without owning one.</em>
</p>

> **Unofficial, for personal use.** VestaPilot is a community project for use
> with your own board and your own key. It is not affiliated with, endorsed by
> or supported by Vestaboard, Inc. "Vestaboard" is a trademark of Vestaboard,
> Inc. You are responsible for following Vestaboard's terms when you use their
> API.

## Deploy it

You need a Vestaboard with a Read/Write API key, a free Cloudflare account
and a free GitHub account. No programming, and nothing to install.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mattbaylisFL/vestapilot)

No board yet?
[![Get 15% off a Vestaboard](https://img.shields.io/badge/Vestaboard-Get%2015%25%20off-111827?style=for-the-badge)](https://www.vestaboard.com/referral-code?vbref=NGUYOD)
<br>
<sub>That is a referral link: you get 15% off your Vestaboard purchase, and
the author of this project may get a referral reward. You can also
[try VestaPilot on a simulated board](#try-it-without-a-board) without owning one.</sub>

The button copies this project into your own accounts and sets everything
up. It asks for one thing, a **setup token**: make up a phrase and remember
it. When it finishes, open the address it gives you, enter that phrase and
choose a password.

**[The step-by-step guide](docs/deploy.md)** walks through every screen.

Prefer a terminal? From a clone:

```bash
npm install
```

```bash
npx wrangler deploy --var SETUP_TOKEN:choose-something-long
```

Without a setup token, the first visitor to a fresh deployment becomes its
owner, so open your address right away.

After that:

1. On the owner page, paste your Vestaboard Read/Write key and pick your
   timezone. The board shows a welcome message when the key works.
2. Set your quiet hours and daily cap.
3. Connect an assistant (below), turn on some channels, or both.

<p align="center">
  <img src="docs/images/owner-limits.png" width="560" alt="The Limits card on the owner page: quiet hours, timezone and posts per day">
</p>

Everything runs inside Cloudflare's free plan: one Worker and one Durable
Object. There is no database to create and no secret to configure.

### Where to find the Vestaboard key

In the Vestaboard app or web app, open your board's settings, find the API
section and enable the **Read/Write API**. Copy the key it shows. You paste it
into your own VestaPilot and nowhere else.

## Connect an assistant

Your server speaks MCP at `/mcp` and signs clients in with OAuth, so you never
copy a token around. MCP is an open standard, and VestaPilot is not tied to any
one AI product: anything that can connect to a remote MCP server over HTTP can
use it. The address is always the same, `https://<your-address>/mcp`. Two
examples:

- **Claude (web, desktop, mobile):** Settings, Connectors, Add custom
  connector, and enter the address. Approve it in the browser window that
  opens.
- **ChatGPT:** turn on developer mode in the settings, then add a custom
  connector (also called a custom MCP server) with the same address, and
  approve it. Whether this is offered depends on your plan, and the menu names
  change between versions, so follow OpenAI's current help page if they differ.

For any other client, add the address as a remote (streamable HTTP) MCP server
the way that client documents. A command-line agent usually has a one-line
command for it. Claude Code's, as an example:

```bash
claude mcp add --transport http vestapilot https://<your-address>/mcp
```

For a client that cannot do OAuth, create an access token on the owner page
and send it as a bearer token.

Then tell your assistant to read `https://<your-address>/skill.md`. It explains
what the board is for and how to use it well. The short version: post when
something is worth a glance, and an empty board is better than a noisy one.

The tools an assistant gets:

| Tool | What it does |
|---|---|
| `describe_board` | The board's size, what is showing, and the limits in force |
| `preview` | Shows how a message would fit, without posting |
| `notify` | Posts a message, within your limits |
| `clear_board` | Blanks the board |
| `yield_board` / `reclaim_board` | Steps aside for other things that write to the board, and back |
| `list_channels` / `run_channel` | Sees your channels and runs one now |

## Channels

Turn channels on and fill in their settings on the owner page.

<p align="center">
  <img src="docs/images/owner-channels.png" width="560" alt="The Channels card on the owner page, with Countdown and Today switched on">
</p>

| Channel | Shows |
|---|---|
| Today | The day and date, once each morning |
| Weather | Today's forecast from Open-Meteo, no account needed |
| Countdown | Days until a date you choose |
| Calendar | The next thing today from an iCal (.ics) address |
| Quote of the day | A short line from the public domain |

Channel posts go through the same limits as everything else, including the
daily cap.

Want one that is not here? See [docs/channels.md](docs/channels.md). It takes
one folder and about twenty lines.

## Try it without a board

No Cloudflare account and no board needed.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8787, set a password and choose a simulated board. The
owner page draws what the board would show.

## Looking after it

- **Forgotten the password?** Add a variable named `RESET_OWNER` with the value
  `true` to the Worker (Cloudflare dashboard, your Worker, Settings, Variables),
  open `/setup`, choose a new one, then remove the variable.
- **Stop an assistant:** revoke it on the owner page. Access does not expire on
  its own.
- **Update:** the owner page tells you when a newer version is out, and can
  install it with one press or by itself once you connect it to Cloudflare
  (see [docs/deploy.md](docs/deploy.md#afterwards)). Or update by hand: Sync your
  fork (or pull the latest `main`) and deploy again. Your settings and history
  live in the Durable Object and survive a deploy.
- **The version check:** once a day the server fetches one small public file
  from vestapilot.com and checks its signature. It sends nothing about you,
  your board or your deployment. Set the variable `UPDATE_CHECK` to `false`
  to turn it off.
- **Remove it:** delete the Worker in the Cloudflare dashboard. That deletes
  everything it stored, including the key.

## How it is built

```
src/
  index.ts        the router
  instance.ts     the Durable Object: owner, board, channels and sign-in state
  core/           pure code with no platform imports: the fit solver, time
  board/          the only code that talks to Vestaboard
  arbiter/        policy.ts (the rules, pure) and arbiter.ts (the Durable Object)
  channels/       one folder per channel, plus the contract and the runner
  mcp/            tool schemas and the /mcp endpoint
  oauth/          authorization for MCP clients
  owner/          setup, sign-in and the owner page
  auth/           sessions, clients and tokens in SQLite
public/
  skill.md        what an assistant reads to use this well
  heartbeat.md    guidance for a scheduled run
site/             the page at vestapilot.com
```

The pages contain no script at all, and the server has no runtime
dependencies.

```bash
npm run check
```

runs the typecheck, the channel contract check and the unit tests, and

```bash
npm run test:e2e:local
```

walks a fresh local instance through its whole life with a simulated board.

## Contributing

Channels, fixes and docs are all welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) first, and [docs/design.md](docs/design.md)
for why it is built this way; pull requests need the short
agreement in [CLA.md](CLA.md). Questions and ideas go in
[Discussions](https://github.com/mattbaylisFL/vestapilot/discussions); issues are for bugs and channel proposals. Security
problems go through [private reporting](SECURITY.md), not issues.

## License

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE):
free to use, change and share for any non-commercial purpose, as long as the
license and its notice travel with it. Commercial use needs a separate
written grant. The license covers the code,
not the VestaPilot name. See [NOTICE](NOTICE).
