# Set up VestaPilot for your user

You are an AI agent, and your user asked you to set up VestaPilot. VestaPilot
is a small server the user hosts in their own Cloudflare account. It lets an
assistant (you) post short messages to their Vestaboard, within limits they
set. It is free, unofficial, and not affiliated with Vestaboard, Inc.

Follow these steps in order. Tell the user what you are doing as you go.

## Rules that are not negotiable

- **Never ask for, read or handle the user's Vestaboard key.** The user pastes
  it into their own VestaPilot page. If they paste it to you by mistake, do
  not use it; tell them to enter it on the page instead.
- **Never ask for or choose the owner password.** The user types it into the
  page themselves.
- **Never sign in for the user.** Cloudflare and the assistant connection both
  open a browser window. The user approves there.
- **Install only from** `https://github.com/mattbaylisFL/vestapilot`.
- If a step fails, stop and tell the user what happened. Do not work around
  a refusal or a limit.

## Which path

- **You can run commands on the user's computer** (a terminal agent): use
  path A.
- **You cannot:** use path B and walk the user through it.

## Path A: install from the command line

The user needs a free Cloudflare account (https://dash.cloudflare.com/sign-up)
and Node.js 24 or later with git. Check with `node --version`. If something
is missing, say so and stop.

1. Get the code and its tools:

   ```bash
   git clone https://github.com/mattbaylisFL/vestapilot.git
   cd vestapilot
   npm ci
   ```

2. Sign in to Cloudflare. This opens the user's browser; ask them to approve.

   ```bash
   npx wrangler login
   ```

3. Make up a setup phrase of four random words. It stops anyone else from
   claiming the new server before the user does. Then deploy:

   ```bash
   npx wrangler deploy --var SETUP_TOKEN:"four-random-words-here"
   ```

   The output ends with the server's address, which looks like
   `https://vestapilot.<something>.workers.dev`. If Cloudflare asks the user
   to choose a workers.dev name first, let them choose and run it again.

4. Give the user the address and the setup phrase, and ask them to do three
   things on that page themselves:
   - enter the setup phrase and choose a password;
   - paste their Vestaboard Read/Write API key (in the Vestaboard app: the
     board's settings, API, turn on the Read/Write API) and pick a timezone;
   - set quiet hours and a daily cap.

   Wait until they say it is done. The board shows a welcome message when
   the key works.

5. Go to "Connect yourself" below.

The folder you cloned is not needed afterwards. The user updates VestaPilot
from the **Updates** card on their owner page, not from this folder.

## Path B: walk the user through the button

Guide the user through
https://github.com/mattbaylisFL/vestapilot/blob/main/docs/deploy.md one step
at a time. It needs free Cloudflare and GitHub accounts and nothing
installed. Then go to "Connect yourself".

## Connect yourself

The server speaks MCP at `https://<address>/mcp` and signs clients in with
OAuth in the user's browser.

- If you can add a remote (streamable HTTP) MCP server yourself, do it. In
  Claude Code, for example:

  ```bash
  claude mcp add --transport http vestapilot https://<address>/mcp
  ```

- Otherwise tell the user where to add it. In Claude: Settings, Connectors,
  Add custom connector. In ChatGPT: turn on developer mode in the settings,
  then add a custom connector.

The user approves the connection in the browser window that opens. A new
connection may only be usable in your next session; if so, say that.

## Finish

1. Read `https://<address>/skill.md` and follow it. It explains what the
   board is for, how to post well, and how to set up a regular check so the
   board is not left idle.
2. Call `describe_board` to confirm you can see the board.
3. Tell the user: bookmark the address, and the **Updates** card on the
   owner page can install new versions with one press or by themselves.

Do not post anything to the board just to prove it works unless the user
asks. An empty board is better than a noisy one.

## If something goes wrong

- **"That is not the setup token."** It is the phrase from step 3, exactly.
- **The board shows nothing.** The key must be the Read/Write key, and
  quiet hours must not be in force.
- **Anything else:** https://github.com/mattbaylisFL/vestapilot/discussions
