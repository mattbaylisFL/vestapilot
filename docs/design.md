# Design notes

Why VestaPilot is built the way it is. Read this before proposing a change to
its shape. [CONTRIBUTING.md](../CONTRIBUTING.md) lists what needs a
conversation first; this page gives the reasons, so the conversation can
start further along.

None of this is permanent. Each choice has a reason, and a pull request that
answers the reason is welcome.

## What it is for

One person, one board, one small server they run themselves. An AI assistant
connects to the server and asks it to post. The server decides whether and
when that happens, inside limits the owner set.

Two goals drive almost every choice below:

- **The owner stays in charge of their wall.** An assistant can ask. It
  cannot insist, and it cannot change the limits.
- **A stranger can deploy it, and a stranger can contribute to it, safely.**
  Few moving parts, nothing secret to configure, and clear walls around the
  code that outsiders write.

## One Worker, one Durable Object, no database

A deployment is a single Cloudflare Worker and a single SQLite-backed Durable
Object (`src/instance.ts`). Settings, the queue, history, sessions, OAuth
clients and tokens all live in that object's storage.

Why:

- **Installing it is one step.** There is no database to create, no queue to
  bind and no secret to set before it boots. That is what lets the Deploy
  button work for someone who is not a programmer.
- **It fits the free plan** with a lot of room to spare.
- **Removing it is one step.** Delete the Worker and everything it stored is
  gone, the board key included.
- **One object is one place to reason about.** The SQL API is synchronous, so
  a read followed by a write cannot interleave with another request. "Use
  this code exactly once" needs no locking (`src/auth/store.ts`).

Scheduling uses the object's alarm, not a cron trigger, for the same reason:
one resource, nothing else to provision.

One thing this does not give you for free: a Durable Object will accept a
second call while the first is waiting on the network. Every entry point that
talks to the board therefore runs inside `serialize()` in
`src/arbiter/arbiter.ts`. Without it, two posts could both see the write
window as clear. Keep that in mind when adding an entry point.

## No runtime dependencies, and no script in any page

The deployed server imports nothing from npm. The pages are server-rendered
HTML with no JavaScript at all.

Why:

- **The owner pastes a board key into this server.** Every dependency is code
  that could read it. With none, the code a person needs to trust is the code
  in this repository.
- **The Content-Security-Policy can be as strict as a policy gets**
  (`src/http.ts`). There is no script to allow, so there is none to inject.
- **It keeps working.** Nothing to update, nothing to break on a new major
  version, nothing to audit beyond the development tools.

A form and a redirect do everything the owner page needs. If a feature seems
to need script, look for the version of it that does not.

## The board key stays inside, and assistants never see it

The owner pastes their Vestaboard Read/Write key into their own deployment
once. It is stored in the Durable Object and used only by `src/board/`.

- No page shows it back. No tool result, log line or error contains it.
  Errors are scrubbed before they are logged (`src/crypto.ts`).
- An assistant gets its own access token through OAuth. That token lets it
  ask this server to post. It is not the board key and cannot be turned into
  it.
- Access tokens, session tokens and client secrets are stored as hashes, so
  the stored values are not usable as credentials.

OAuth is there because remote MCP clients connect that way and no other
(`src/oauth/routes.ts`). The consent screen is only shown to a browser that
holds the owner's session, so the person approving is always the owner.

## Everything that writes goes through the arbiter

`src/arbiter/` is the only path to the board. Nothing else may call the
Vestaboard API, and `test/boundaries.test.ts` enforces it. That is what makes
the owner's limits hold in fact, not as conventions a caller could forget.

The rules live in `policy.ts` as pure functions: given this state, what
should happen. They take no clock, storage or network. `arbiter.ts` reads
state, asks the policy, and carries out the answer. The split exists so the
rules can be tested exhaustively without a Durable Object.

The order of the checks is part of the behavior:

1. **Fit first.** Content that cannot fit is refused before any budget is
   spent, so a caller learns that without using up a post.
2. **The daily cap, with no exemption for urgency.** The cap is the owner's
   budget for their wall. A budget an eager caller can opt out of is not a
   budget.
3. **Quiet hours.** Ambient posts are held until morning. Normal posts are
   refused. Only an urgent post that is explicitly forced goes through, and
   it is logged as such.
4. **Pacing.** The board drops messages sent too close together, so writes
   are spaced and a short queue sits behind the write window. The queue is a
   buffer, not a backlog: it is small, and nothing waits longer than half a
   day, because a message that old has lost its meaning.

Refusals are final and say why in words an assistant can act on ("Do not
retry until tomorrow"). An assistant cannot change the limits, pause the
board or unpause it. Those belong to the owner page.

**Do not add a path around the limits.** A separate budget for channels was
considered and rejected for exactly that reason: it would be a way around the
owner's cap.

## Sharing the wall

Other things write to a Vestaboard: the official app and its channels,
a person in the room. VestaPilot notices when the board shows something it
did not post, steps back for a while, and yields entirely if it keeps
happening. It does not fight to restore its own content. A wall that flips
back and forth is worse than one that shows the other writer's message.

## Fitting text is deterministic

A split-flap cell can show one of a fixed set of flaps, and a board has a
fixed grid (6 by 22 on a Flagship, 3 by 15 on a Note). `src/core/fit/` turns
a headline and a few details into that grid.

- **No model call.** Fitting is a mechanical problem. A model on this path
  would add delay and make the same input produce different walls.
- **A ladder, in a fixed order.** Each rung gives up a little more than the
  last, and the solver stops at the first one that fits. Shortening that
  keeps the information always comes before dropping any, and detail is
  dropped before the headline is cut.
- **A structured refusal beats a truncated wall.** If nothing fits, the
  caller gets a named reason it can act on.
- **Layout is opinionated, not configurable.** The board is read from across
  a room. There is one good answer per shape of content, so there are no
  layout options for a caller to get wrong.
- **The character set is ground truth** (`charset.ts`), and it differs by
  model in one place: code 62 is a degree sign on a Flagship and a heart on a
  Note. Anything that turns text into codes has to know which board it is
  for.

The solver's output is pinned by `fixtures/fit-goldens.json`. If
`test/goldens.test.ts` fails, the wall changed for some input. That may be
what you intended, but it is a decision: regenerate the goldens only on
purpose, and say so in the pull request.

`src/core/` imports nothing from the platform, so all of this runs and tests
anywhere.

## Channels are sandboxed and compiled in

A channel is one folder under `src/channels/` that returns something worth
showing on a schedule, or nothing. See [channels.md](channels.md) for how to
write one. The design choices behind the contract:

- **A channel never posts.** It returns content, and the arbiter decides
  whether and when it reaches the board. A channel author never thinks about
  fitting, pacing, quiet hours or the cap, and cannot get them wrong.
- **A channel gets a context object and nothing else.** No environment, no
  storage, no board client, no other channel's settings. That is what makes a
  channel written by a stranger safe for an owner to turn on.
- **Its only network access is the `fetch` it is handed**
  (`src/channels/fetch.ts`): public https addresses, GET only, a few requests
  per run, a timeout and a size cap.
- **A channel cannot be urgent.** Only a person or an assistant can post
  through quiet hours.
- **Secret settings are write-only.** The owner page never shows one back.
- **Channels are compiled in.** There is no loading of code at run time, so
  the code that runs is the code that was reviewed and deployed. The cost is
  that a new channel means a redeploy.
- **Registration is generated.** Adding a channel edits no shared file, so
  two contributors never conflict.

If a channel cannot do what it needs inside these walls, change the channel.
Widening the sandbox for one channel widens it for every channel.

## The simulated board is a real board type

`src/board/client.ts` has two boards behind one interface: the live one and a
simulated one that lives in the Durable Object. The simulator is not a test
double. The arbiter, the solver and the sharing logic run identically against
both.

That is why you can develop, run the end-to-end walk and review a pull
request without owning a board or a key, and why CI can cover the whole path.
A deployment only offers the simulated board when `ALLOW_SIMULATED_BOARDS` is
on, which local development does for you.

## MCP is the one way in for assistants

Assistants reach the server over MCP at `/mcp` and nowhere else. MCP is an
open standard, so the server is not tied to one AI product: Claude, ChatGPT
and any other client that can use a remote MCP server connect the same way.
Do not add behavior that only works with one of them. One surface
means one set of tools to describe well and one place to check permissions.

The tool descriptions in `src/mcp/server.ts` are written for a model that is
deciding what to send, at the moment it fills in each parameter. Treat them
as product text, not as comments: they say what survives and what gets
dropped.

A second way in (another protocol, another kind of sign-in) doubles what has
to be reviewed and kept safe, so it needs a conversation first.

## First run and recovery

- **The first visitor to a fresh deployment becomes its owner**, by choosing
  a password. A deployment made with a `SETUP_TOKEN` also asks for that
  token, which closes the race. The Deploy button is set up to ask for one.
- **A forgotten password is reset from the Cloudflare account**, by setting
  `RESET_OWNER`. Only someone who controls the account can do that, which is
  the right test of who the owner is.
- There is no email, so there is no mail service to configure and no
  password-reset message to forge.

## One owner, one board

A deployment serves one person. There are no user accounts, no roles and no
way for one deployment to drive several people's boards.

This is what keeps everything above simple: one Durable Object, one key, one
set of limits, one person who can approve an assistant. Someone who wants a
second board deploys a second copy. Changes that make one deployment serve
several people will be declined.

## Knowing about updates

Once a day a deployment fetches one small public file and checks its two
signatures against the release keys in `src/release.ts`. If the version is
newer, the owner page says so. Nothing about the owner, the board or the
deployment is sent, and `UPDATE_CHECK=false` turns it off.

The notice is signed so that a deployment only believes the project's own
releases, wherever the file was served from. A notice by itself can only point at a page to read.

## Installing updates

A deployment can replace itself with a newer version, but only when its
owner has connected it to Cloudflare. The code is in `src/update/`.

- **The owner gives the permission.** The owner page links to Cloudflare's
  token form, filled in for one permission (edit Workers), and the owner
  pastes the token back. It is stored in the Durable Object, like the board
  key, and is never shown, logged or put in a message. Cloudflare has no
  narrower permission than "Workers in this account", and the page says so.
- **Only a signed release is installed.** The signed notice names the
  release file and its SHA-256. The file is used only if its size and hash
  match, so both signatures cover it. A version that is not newer is never
  installed.
- **The owner's settings are not the release's to change.** Variables the
  owner set are sent back as they are, secrets are kept by Cloudflare, and a
  release file that tries to set either is refused. The Durable Object and
  its storage are untouched; storage migrations are sent only when the
  release has one the deployment has not had.
- **Manual or automatic is the owner's choice.** Automatic means the
  Durable Object's alarm looks once a day and installs what is new. After
  three failures on one version it stops trying that version.
- **It will not touch another Worker.** Before uploading, it reads the
  Worker under the stored name and checks that it has this project's Durable
  Object.

A maintainer makes a release with `scripts/release-build.mjs`, which writes
the release file, then `scripts/release-sign.mjs`, which signs its hash into
the notice.

## Cryptography

The project has one public-key signature and a few hashes. It encrypts
nothing itself: connections are protected by Cloudflare's TLS, and stored
data by Cloudflare's storage.

- **Release notices carry two signatures, and both must be good:** Ed25519
  and ML-DSA-65 (FIPS 204). A quantum computer large enough would break
  Ed25519, and ML-DSA is built to hold against one. ML-DSA is also much
  newer, so the long-established signature stays beside it. Forging a notice
  means breaking both. This has been the format since the first release, so
  there is no older single-signature notice to stay compatible with.
- **ML-DSA comes from the platform, not a library.** It needs the
  `webcrypto_modern_algorithms` compatibility flag in `wrangler.jsonc`.
  Cloudflare says that interface may still change. If it does, or the flag
  is removed, verification fails and no notice is shown: the check fails
  closed, and the fix is a new version.
- **Tokens are 192 random bits and stored as SHA-256 hashes.** The owner
  password is stretched with 600,000 rounds of PBKDF2-SHA-256 and a random
  salt, in calls of 100,000 chained together (see `src/crypto.ts`). PKCE uses
  SHA-256 because OAuth requires it. Hashes and random tokens of this size
  are not what a quantum computer threatens, so they are unchanged.
- **Do not add a cryptography dependency or write a primitive by hand.** Use
  Web Crypto. If the platform does not offer what a change needs, open an
  issue first.

## Words

Text on the pages and in errors is for people who are not programmers: short
sentences that say what happened and what to do next. Text on the board is
upper case and brief. Text in tool results is for an assistant, and says
plainly whether to retry.

Text files are plain ASCII and use US spelling.
