## What this changes

<!-- One or two sentences. Link an issue if there is one. -->

## How it was checked

- [ ] `npm run check` passes (typecheck, channel contract, unit tests)
- [ ] `npm run test:e2e:local` passes, if this touches anything outside `src/channels/`

## For a new or changed channel

- [ ] It is one folder under `src/channels/` with `index.ts`, `index.test.ts` and `README.md`
- [ ] It edits nothing outside its folder except the generated `registry.ts`
- [ ] The README names any service it calls and whether that needs an account

## Agreement

- [ ] I have read [CLA.md](../blob/main/CLA.md) and agree to it for this contribution.

A pull request cannot be merged without the agreement box checked.
