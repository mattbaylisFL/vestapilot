/**
 * The end-to-end golden corpus for the fit pipeline.
 *
 * WHY THIS EXISTS. The Swift port (PRD-IOS R1) must prove itself against the
 * TypeScript solver before any UI work starts, and "prove" means byte-for-byte
 * frame equality, not passing a rewritten test suite. The unit tests in
 * fit.test.ts pin individual behaviors; this corpus pins the COMPOSED result -
 * input in, full frame and fit report out - in a JSON file both languages can
 * read. The Swift XCTest suite consumes fixtures/fit-goldens.json verbatim.
 *
 * Every behavior the 38 unit tests protect appears here as at least one
 * end-to-end case: charset normalization (case folding, smart punctuation,
 * accents, emoji drops, currency spelling), the per-geometry code-62 split
 * (degree on Flagship, heart on Note - mis-encoding this once meant a degree
 * rendering as a heart on a real wall), status chips, metrics, the transform
 * ladder (abbreviation, numeric compression, wrap, truncation), overflow
 * escalation, both failure modes, and the welcome frames.
 *
 * Cases are DATA, deliberately: adding one here regenerates the goldens and
 * extends the Swift suite with zero code in either language.
 */

import type { Content, Geometry } from '../../src/core/fit/layout.js';

export type GeometryName = 'flagship' | 'note';

export interface SolveCase {
  kind: 'solve';
  name: string;
  geometry: GeometryName;
  input: Content;
}

export interface WelcomeCase {
  kind: 'welcome';
  name: string;
  geometry: GeometryName;
}

export type CorpusCase = SolveCase | WelcomeCase;

const solve = (name: string, geometry: GeometryName, input: Content): SolveCase => ({
  kind: 'solve',
  name,
  geometry,
  input,
});

export const CORPUS: CorpusCase[] = [
  // --- verbatim fits -------------------------------------------------------
  solve('plain headline fits verbatim', 'flagship', { headline: 'LEAVE BY 8:40' }),
  solve('plain headline fits verbatim on a Note', 'note', { headline: 'LEAVE BY 8:40' }),
  solve('lowercase input is uppercased', 'flagship', { headline: 'leave by 8:40' }),
  solve('the canonical example', 'flagship', { headline: 'SOCCER PICKUP 4:15' }),

  // --- charset normalization ----------------------------------------------
  solve('smart quotes and dashes substitute', 'flagship', {
    headline: 'IT’S 9–10 — “GO”',
  }),
  solve('accents fold to base letters', 'flagship', { headline: 'CAFÉ RÜCKBLICK' }),
  solve('emoji are dropped and reported', 'flagship', { headline: 'SHIP IT \u{1F680}' }),
  solve('currencies spell out, never redenominate', 'flagship', { headline: '€50 AND £50' }),

  // --- the code-62 split: degree on Flagship, heart on Note ----------------
  solve('degree sign encodes on a Flagship', 'flagship', { headline: '72° AND SUNNY' }),
  solve('degree sign drops on a Note', 'note', { headline: '72° AND SUNNY' }),
  solve('heart drops on a Flagship', 'flagship', { headline: 'I ♥ NY' }),
  solve('heart encodes on a Note', 'note', { headline: 'I ♥ NY' }),

  // --- status chips and metrics -------------------------------------------
  solve('ok status renders a green chip', 'flagship', { headline: 'BACKUP DONE', status: 'ok' }),
  solve('error status renders a red chip', 'flagship', { headline: 'SUMP PUMP OFFLINE', status: 'error' }),
  solve('info status on a Note', 'note', { headline: 'GUESTS AT 6', status: 'info' }),
  solve('metrics lay out as label-value rows', 'flagship', {
    headline: 'AIR QUALITY',
    metrics: [
      { label: 'AQI', value: '42' },
      { label: 'PM2.5', value: '9' },
    ],
  }),

  // --- detail wrapping ------------------------------------------------------
  solve('detail wraps across rows', 'flagship', {
    headline: 'TRASH DAY TOMORROW',
    detail: 'BINS TO THE CURB BEFORE 7AM PLEASE',
  }),
  solve('headline plus detail on the small geometry', 'note', {
    headline: 'DENTIST 4:15',
    detail: 'SAM',
  }),

  // --- the transform ladder -------------------------------------------------
  solve('abbreviation rung engages', 'flagship', {
    headline: 'MEETING IN FIFTEEN MINUTES ON THE SECOND FLOOR CONFERENCE ROOM',
  }),
  solve('numeric compression rung engages', 'flagship', {
    headline: '1,240,000 STEPS THIS YEAR AND STILL GOING STRONG TOGETHER',
  }),
  solve('truncation is the last resort and says so', 'flagship', {
    headline:
      'THE QUARTERLY ALL HANDS MEETING HAS BEEN RESCHEDULED TO THURSDAY AFTERNOON AT THREE THIRTY IN THE MAIN AUDITORIUM DOWNSTAIRS',
  }),
  solve('long content that needs every rung on a Note', 'note', {
    headline: 'DEPARTURE DELAYED APPROXIMATELY TWENTY FIVE MINUTES',
  }),

  // --- failures and near-failures, captured as goldens too ------------------
  solve('an unbreakable word hard-wraps and truncates rather than failing', 'note', {
    headline: 'PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSISREDUX',
  }),
  solve('content that normalizes to nothing is a structured cannot_fit', 'flagship', {
    // Every character is an emoji with no flap; after the drop there is
    // nothing left to post, and the caller gets a named reason, not garbage.
    headline: '\u{1F680}\u{1F389}\u{1F525}',
  }),
  solve('empty content is refused with guidance', 'flagship', { headline: '   ' }),

  // --- welcome frames ---------------------------------------------------------
  { kind: 'welcome', name: 'welcome: Flagship', geometry: 'flagship' },
  { kind: 'welcome', name: 'welcome: Note', geometry: 'note' },
];
