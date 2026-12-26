# Notes for AI coding agents

You are working on VestaPilot: a single-owner, self-hosted server (one
Cloudflare Worker, one Durable Object) that lets an AI assistant post to the
owner's Vestaboard. Read `README.md` for what it is and `CONTRIBUTING.md` for
what gets merged.

## Commands

- `npm run check`: typecheck, channel contract, unit tests. Run before you
  say a change is done.
- `npm run test:e2e:local`: starts a throwaway local instance with a
  simulated board and walks it end to end. Run it for anything outside
  `src/channels/`.
- `npm run dev`: local server at http://localhost:8787 with a simulated board.
- `npm run channel:new <id>`: scaffold a channel. `docs/channels.md` is the guide.

## Rules that are easy to break

- **No runtime dependencies and no script in any page.** The pages are
  server-rendered HTML with a strict Content-Security-Policy. Do not add a
  framework, a bundle or an inline script.
- **Layers.** `src/core/` is pure and imports nothing from the platform.
  `src/arbiter/policy.ts` is pure; side effects live in `arbiter.ts`. Only
  `src/board/` talks to Vestaboard. `test/boundaries.test.ts` enforces this.
- **A channel touches only its own folder.** It imports `../define.js` and
  `../kit.js` and nothing else, never posts directly, and reaches the network
  only through the `fetch` it is handed. Do not widen that sandbox to make a
  channel work; change the channel.
- **The owner's limits are final.** Quiet hours, the daily cap and pause
  apply to every writer. Do not add a path around them.
- **The Vestaboard key never leaves the Durable Object.** No page, tool
  result, log line or error may contain it, or an access token, or a secret
  channel setting.
- **Fit goldens are a decision.** If `test/goldens.test.ts` fails, the solver's
  output changed. Do not regenerate `fixtures/fit-goldens.json` unless the
  change is intended and the pull request says so.
- **Plain ASCII** in text files (`scripts/ascii-check.sh`). Use a hyphen,
  never a long dash.
- **One owner, one board.** Do not add user accounts or anything
  that makes one deployment serve several people.
- **Never commit a key, a token or a real deployment address.** Test with the
  simulated board.

## Words

Text on the pages and in errors is for people who are not programmers:
short sentences, say what happened and what to do next. Text on the board is
upper case and brief.
