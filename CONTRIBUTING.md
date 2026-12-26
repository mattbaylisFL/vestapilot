# Contributing

Thanks for wanting to help. This is a small project kept by volunteers, so
the rules are short.

## The quick version

1. Fork, branch, change, and run `npm run check`.
2. Open a pull request and check the agreement box ([CLA.md](CLA.md)).
3. A maintainer reviews it by hand. There is no bot, so allow a few days.

## Questions and ideas

Ask questions and float ideas in [Discussions](https://github.com/mattbaylisFL/vestapilot/discussions). Issues are for bugs
and for channel proposals.

## What is easy to get merged

- **A new channel.** One folder under `src/channels/`. See
  [docs/channels.md](docs/channels.md). This is the best first contribution.
- **A fix with a test** that fails before and passes after.
- **Clearer docs.**

## What to talk about first

Start a [discussion](https://github.com/mattbaylisFL/vestapilot/discussions/categories/ideas) before writing code for any of
these, because they may not fit.
[docs/design.md](docs/design.md) explains the reasons behind each one:

- Anything that adds a runtime dependency. The server has none, on purpose.
- Anything that adds script to the pages. They have none, on purpose.
- A new way in (another protocol, another kind of sign-in) or a change to the
  limits an owner sets.
- Anything that makes one deployment serve more than one owner or board.
- Changes to the fit solver's output. Its results are pinned by golden files
  (`fixtures/fit-goldens.json`), and regenerating them is a decision.

## Ground rules

- **Personal use.** This project exists for people to use with their own
  boards. Changes aimed at running it as a paid or shared service will be
  declined.
- **Never commit a key.** Not a Vestaboard key, not a token, not a real
  deployment's address. Test with the simulated board (`npm run dev`).
- **Plain ASCII in text files.** No smart quotes or long dashes;
  `scripts/ascii-check.sh` runs in CI. The board's own character set and the
  fit tests are the exceptions.
- **Keep the layers.** `src/core/` imports nothing from the platform.
  `src/arbiter/policy.ts` is pure. A channel imports only `define.ts` and
  `kit.ts` (and `testing.ts` in its test). `test/boundaries.test.ts` and
  `npm run channel:check` enforce this.
- **Words on the pages are for people.** Short sentences, no jargon, and say
  what happened and what to do next.

## Running things

You need Node 24.7 or later: the tests sign with ML-DSA, which older versions
of Node do not have.

```bash
npm install
```

```bash
npm run dev
```

starts a local server at http://localhost:8787 that offers a simulated board.

```bash
npm run check
```

is the typecheck, the channel contract and the unit tests.

```bash
npm run test:e2e:local
```

starts a throwaway instance, walks it through setup, sign-in, an assistant
connecting, posting, channels and limits, and stops it. Run it for anything
outside `src/channels/`.

## Review

Maintainers may ask for changes, take a while, or say no. A "no" is about
fit, not about you. See the [code of conduct](CODE_OF_CONDUCT.md).
