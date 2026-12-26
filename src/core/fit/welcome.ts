/**
 * The first thing a newly-connected board says.
 *
 * Everything else in this codebase is written to never surprise a physical
 * board without permission - the pause switch, the scope split,
 * quiet hours. Connect is the one moment that gets an exception on purpose:
 * it is the single most useful proof VestaPilot can offer, because it is the
 * same proof a person would trust from a stranger claiming a wire was live -
 * make it visibly do the thing. A green checkmark in a browser proves the API
 * key parsed. A message appearing on the wall proves the whole path works,
 * credential to board, which is the only claim that actually matters.
 */

import { BLANK, CHIP, decodeLine, encodeLine } from './charset.js';
import { isNoteGeometry, type Frame, type Geometry } from './layout.js';

/**
 * 4 rows x 7 columns, in red chips. Small hearts stop reading as a heart
 * below about four rows, and four is the most a Flagship can spare once two
 * lines of text are on the board - one row more and either the text or the
 * glyph loses its line.
 *
 * This is the ONLY heart a Flagship can show. Confirmed against
 * docs.vestaboard.com/docs/characterCodes: the Flagship has no heart flap at
 * all - code 62 there is a degree sign - so an approximation in color is the
 * honest best available, not a stand-in for something better.
 */
const HEART_4X7 = ['.XX.XX.', 'XXXXXXX', '.XXXXX.', '..XXX..'];
const HEART_COLS = 7;

export function composeWelcome(geometry: Geometry): Frame {
  const { rows, cols } = geometry;
  const isNote = isNoteGeometry(geometry);

  // A Note has a REAL heart flap (code 62 there, confirmed against the same
  // docs) - an actual glyph the hardware draws, not chips arranged to suggest
  // one. So its three rows go to the message plus that one real character,
  // rather than to the pixel approximation a Flagship needs instead.
  if (isNote) {
    const lines: number[][] = [];
    if (rows >= 2) lines.push(centered('CONNECTED TO', cols, isNote));
    lines.push(centered('VESTAPILOT', cols, isNote));
    if (rows >= 3) lines.push(centered('♥', cols, isNote));
    return frameFrom(lines, geometry, isNote);
  }

  // The full treatment: two lines of text and the heart glyph beneath, using
  // every row on a Flagship with nothing left over. A board taller than six
  // rows does not exist yet, but centering the block rather than assuming
  // exactly six rows means one will not need this file rewritten to fit it.
  if (rows >= 6 && cols >= HEART_COLS) {
    const block: number[][] = [centered('CONNECTED TO', cols, isNote), centered('VESTAPILOT', cols, isNote)];
    for (const line of HEART_4X7) block.push(heartRow(line, cols));
    return frameFrom(block, geometry, isNote);
  }

  // Neither a recognized Note nor tall enough for the pixel glyph: some other
  // short geometry. No honest way to draw a heart SHAPE in one row, so a red
  // flourish stands in - the same call identify.ts makes for its own glyph at
  // this size - rather than a smaller heart attempt that would not read as one.
  const lines: number[][] = [];
  if (rows >= 2) lines.push(centered('CONNECTED TO', cols, isNote));
  lines.push(centered('VESTAPILOT', cols, isNote));
  if (rows >= 3) lines.push(accentRow(cols));
  return frameFrom(lines, geometry, isNote);
}

/** Vertically center a stack of rows within the board and decode for preview. */
function frameFrom(lines: number[][], geometry: Geometry, isNote: boolean): Frame {
  const { rows, cols } = geometry;
  const top = Math.max(0, Math.floor((rows - lines.length) / 2));
  const grid: number[][] = [];
  for (let r = 0; r < rows; r += 1) {
    grid.push(lines[r - top] ?? new Array<number>(cols).fill(BLANK));
  }
  return { codes: grid, lines: grid.map((row) => decodeLine(row, isNote)) };
}

/** One row of the Flagship's pixel heart, centered and padded to the board's width. */
function heartRow(pattern: string, cols: number): number[] {
  const left = Math.max(0, Math.floor((cols - HEART_COLS) / 2));
  const row = new Array<number>(cols).fill(BLANK);
  pattern.split('').forEach((pixel, index) => {
    const col = left + index;
    if (pixel === 'X' && col >= 0 && col < cols) row[col] = CHIP.red;
  });
  return row;
}

/** A short centered bar of red chips, for boards too short for either heart. */
function accentRow(cols: number): number[] {
  const width = Math.min(5, Math.max(1, Math.floor(cols / 3)));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const row = new Array<number>(cols).fill(BLANK);
  for (let c = left; c < left + width && c < cols; c += 1) row[c] = CHIP.red;
  return row;
}

function centered(text: string, cols: number, isNote: boolean): number[] {
  const clipped = text.toUpperCase().slice(0, cols);
  const pad = Math.floor((cols - clipped.length) / 2);
  return encodeLine((' '.repeat(Math.max(0, pad)) + clipped).padEnd(cols, ' ').slice(0, cols), isNote);
}
