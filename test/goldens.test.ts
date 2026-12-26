/**
 * The golden gate for the fit pipeline.
 *
 * TWO MODES, one file, so the fixtures can never drift from the code that
 * checks them:
 *
 *   normal run:            reads fixtures/fit-goldens.json and asserts the
 *                          current solver reproduces every recorded result
 *                          byte-for-byte. This runs in `npm test`, so a
 *                          solver change that alters any frame FAILS CI until
 *                          the goldens are deliberately regenerated.
 *
 *   GOLDEN_EXPORT=1 run:   regenerates the JSON from the corpus, then still
 *                          asserts parity against what it just wrote.
 *                          Regeneration is a decision, not a side effect.
 *
 * The fixture records the FULL result - codes grid, text lines, fit report,
 * failure messages - so a change to anything a person sees is caught, not
 * just a change to the grid.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CORPUS } from './fixtures/fit-corpus.js';
import { FLAGSHIP, NOTE, type Geometry } from '../src/core/fit/layout.js';
import { solve } from '../src/core/fit/solver.js';
import { composeWelcome } from '../src/core/fit/welcome.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'fit-goldens.json',
);

const GEOMETRIES: Record<'flagship' | 'note', Geometry> = {
  flagship: FLAGSHIP,
  note: NOTE,
};

/** Run one corpus case against the live solver. */
function produce(entry: (typeof CORPUS)[number]): unknown {
  const geometry = GEOMETRIES[entry.geometry];
  switch (entry.kind) {
    case 'solve':
      return solve(entry.input, geometry);
    case 'welcome':
      return composeWelcome(geometry);
  }
}

interface GoldenFile {
  /** Bump when the fixture SHAPE changes. */
  schema: 1;
  generatedBy: string;
  cases: Array<{ name: string; kind: string; geometry: string; case: unknown; expected: unknown }>;
}

function generate(): GoldenFile {
  return {
    schema: 1,
    generatedBy: 'test/goldens.test.ts (GOLDEN_EXPORT=1 npx vitest run test/goldens.test.ts)',
    cases: CORPUS.map((entry) => ({
      name: entry.name,
      kind: entry.kind,
      geometry: entry.geometry,
      case: entry,
      expected: produce(entry),
    })),
  };
}

if (process.env.GOLDEN_EXPORT === '1') {
  const file = generate();
  mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
  writeFileSync(FIXTURE_PATH, `${JSON.stringify(file, null, 2)}\n`);
}

describe('fit goldens', () => {
  const stored = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as GoldenFile;

  it('fixture schema is the one this test understands', () => {
    expect(stored.schema).toBe(1);
  });

  it('every corpus case has a stored golden, and nothing extra lingers', () => {
    expect(stored.cases.map((c) => c.name).sort()).toEqual(CORPUS.map((c) => c.name).sort());
  });

  for (const entry of CORPUS) {
    it(`golden: ${entry.name}`, () => {
      const recorded = stored.cases.find((c) => c.name === entry.name);
      expect(recorded, 'missing from fixtures - regenerate with GOLDEN_EXPORT=1').toBeTruthy();
      // JSON round-trip the live result so undefined-vs-absent cannot produce
      // a false mismatch.
      const live = JSON.parse(JSON.stringify(produce(entry)));
      expect(live).toEqual(recorded!.expected);
    });
  }
});
