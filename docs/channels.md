# Writing a channel

A channel puts something worth a glance on the board on a schedule. It is one
folder with three files, it cannot break anything outside itself, and you can
write and test one without a board or a Cloudflare account.

## Start

```bash
npm run channel:new tide-times
```

creates `src/channels/tide-times/` with a working `index.ts`, a test and a
README, and adds it to the generated registry. The id is lowercase letters,
digits and dashes, and is the folder name.

## The whole contract

```ts
import { defineChannel } from '../define.js';
import { daysBetween, localDate } from '../kit.js';

export default defineChannel({
  id: 'countdown',
  name: 'Countdown',
  description: 'Days until a date you choose.',
  settings: {
    label: { type: 'string', label: 'What are we counting down to', required: true, maxLength: 40 },
    date: { type: 'date', label: 'Date', required: true },
  },
  schedule: { at: ['07:10'] },
  run({ now, timezone, settings }) {
    const days = daysBetween(localDate(now, timezone).dateKey, settings.date);
    if (days < 0) return null;
    if (days === 0) return { headline: 'TODAY', detail: settings.label, status: 'ok' };
    return { headline: `${days} ${days === 1 ? 'DAY' : 'DAYS'}`, detail: `UNTIL ${settings.label}` };
  },
});
```

That is a complete channel.

### `settings`

Each entry becomes a field on the owner page, and `run` receives the values,
already checked and typed. Field types: `string`, `number`, `date`,
`boolean`, `select` (with `options`). Useful extras: `required`, `default`,
`help`, `placeholder`, `min` and `max`, `maxLength`.

Mark anything that grants access with `secret: true` (a private calendar
address, an API key the owner brings). A secret is write-only on the owner
page and is scrubbed from errors and history.

### `schedule`

In the owner's timezone:

- `{ at: ['07:00', '17:30'] }` runs at those times of day.
- `{ every: '30m' }` runs on an interval, in minutes (`m`) or hours (`h`),
  15 minutes at the least.

### `run`

Receives one object and nothing else:

| Field | What it is |
|---|---|
| `settings` | The owner's values for your fields |
| `now` | The moment of this run. Use it instead of `new Date()` so tests are exact |
| `timezone` | The owner's timezone, such as `America/New_York` |
| `board` | `{ rows, cols }`, if you want to adapt to the size |
| `fetch` | The only way out to the network (below) |

Return content, or `null` when there is nothing worth showing. Returning
`null` often is a sign of a good channel.

```ts
{
  headline: 'RAIN AFTER 3PM',      // the one thing sure to survive fitting
  status: 'warn',                  // optional color chip: see define.ts
  metrics: [{ label: 'HIGH', value: '61' }],   // up to four
  detail: 'TAKE A COAT',           // dropped first when space is tight
  urgency: 'ambient',              // or 'normal'; a channel cannot be urgent
  ttlSeconds: 3600,                // restore what was showing before, after this
}
```

You never lay text out on the grid. Hand back short pieces and the fit
solver arranges them for a Flagship or a Note.

### `fetch`

`context.fetch(url, { headers })` is deliberately narrow:

- `https` addresses on the public internet only. No IP addresses, no local
  or private names, and redirects are checked again.
- `GET` only, four requests per run, eight seconds each, 512 KB each.
- A short list of request headers is passed through (for example `Accept`
  and `Authorization`).

A whole run has 20 seconds. If your source is down, throw or return `null`;
the owner page shows the last error and the board is left alone.

## What a channel cannot do

- Post directly. It returns content; the arbiter decides whether and when it
  reaches the board, under the owner's quiet hours, daily cap and pause.
- Post as urgent, or force its way past another writer.
- See the Vestaboard key, storage, the environment or another channel's
  settings.
- Import anything outside its folder except `../define.js` and `../kit.js`
  (plus `../testing.js` in its test). `npm run channel:check` enforces this.

These limits are what make it reasonable to run a channel a stranger wrote.

## Test it

```ts
import { expect, it } from 'vitest';
import { testChannel } from '../testing.js';
import channel from './index.js';

it('counts whole days in the owner timezone', async () => {
  const { content } = await testChannel(channel, {
    settings: { label: 'LISBON', date: '2027-03-10' },
    now: '2027-03-01T12:00:00Z',
  });
  expect(content).toMatchObject({ headline: '9 DAYS' });
});
```

`testChannel` takes `settings`, `now`, and optionally `timezone`, `board`
and canned `fetch` responses, and returns `{ content, error }`. See the
weather and calendar channels for tests that fake the network, and
`fitOnBoard` in `testing.ts` to check that your text fits.

Then see it for real:

```bash
npm run dev
```

Open http://localhost:8787, choose a simulated board, turn your channel on
and press **Run it now**.

## Before you open a pull request

- `npm run check` passes.
- The folder has `index.ts`, `index.test.ts` and `README.md`.
- The README says what it shows, which service it calls, whether that needs
  an account, and that service's terms for personal, non-commercial use.
- It uses free sources that allow this kind of use. Prefer ones that need no
  account.
- It posts rarely. Once or twice a day suits most channels; the default daily
  cap is 12 and every channel shares it.
- Words on the board are upper case, short and plain. The board has letters,
  digits, basic punctuation and seven colors.

## Housekeeping commands

| Command | Does |
|---|---|
| `npm run channel:new <id>` | Scaffolds a channel |
| `npm run channel:gen` | Rewrites `registry.ts` from the folders |
| `npm run channel:check` | Checks every channel against the folder contract |
