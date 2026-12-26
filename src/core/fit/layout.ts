/**
 * Frame composition: turn structured content into a grid of flap codes.
 *
 * Layout is deliberately opinionated rather than configurable. The board hangs
 * on a wall and is read from across a room, so the only question worth asking
 * is "does this read at a glance", and that has one good answer per content
 * shape rather than a set of options for a caller to get wrong.
 */

import { BLANK, CHIP, encodeLine, decodeLine, type ChipName } from './charset.js';
import { wrap } from './transforms.js';

export interface Geometry {
  rows: number;
  cols: number;
}

export const FLAGSHIP: Geometry = { rows: 6, cols: 22 };
/** Vestaboard Note. Real, common, and not a hypothetical: it is what the first
 *  live board tested against turned out to be. Geometry is detected at connect
 *  rather than assumed, so nothing downstream should hardcode either of these. */
export const NOTE: Geometry = { rows: 3, cols: 15 };

/**
 * Is this geometry a Note? The one thing that hinges on it: code 62 is a
 * degree sign on a Flagship and an actual heart on a Note (confirmed against
 * docs.vestaboard.com/docs/characterCodes) - every place that turns text into
 * flap codes or back needs to know which, so this is the one canonical way to
 * ask, rather than each caller re-deriving it from raw row/col numbers.
 */
export function isNoteGeometry(geometry: Geometry): boolean {
  return geometry.rows === NOTE.rows && geometry.cols === NOTE.cols;
}

export type Status = 'ok' | 'warn' | 'error' | 'info' | 'none';

/** Status renders as a color chip, which is louder and cheaper than the word. */
const STATUS_CHIP: Record<Exclude<Status, 'none'>, ChipName> = {
  ok: 'green',
  warn: 'yellow',
  error: 'red',
  info: 'blue',
};

export interface Metric {
  label: string;
  value: string;
}

export interface Content {
  headline: string;
  status?: Status;
  metrics?: Metric[];
  detail?: string;
}

export interface Frame {
  /** rows x cols grid of Vestaboard character codes. */
  codes: number[][];
  /** The same frame as text, for previews and history. */
  lines: string[];
}

/** Thrown-free failure signal: the content needs more rows than the board has. */
export interface Overflow {
  overflow: true;
  neededRows: number;
  availableRows: number;
}

export type ComposeResult = Frame | Overflow;

export function isOverflow(result: ComposeResult): result is Overflow {
  return (result as Overflow).overflow === true;
}

/**
 * Compose content into a frame, or report overflow so the solver can escalate.
 *
 * Never truncates on its own. Blind truncation is the failure mode this whole
 * product exists to prevent, so shortening decisions belong to the ladder in
 * solver.ts where they are recorded in the fit report.
 */
export function composeFrame(content: Content, geometry: Geometry = FLAGSHIP): ComposeResult {
  const { rows, cols } = geometry;
  const isNote = isNoteGeometry(geometry);
  const hasChip = content.status !== undefined && content.status !== 'none';

  // The chip occupies the first two columns of the headline's opening row.
  const headlineWidth = hasChip ? cols - 2 : cols;
  const headlineLines = content.headline.length > 0 ? wrap(content.headline, headlineWidth) : [];

  const metrics = content.metrics ?? [];
  const metricLines = metrics.map((m) => formatMetric(m, cols));

  const detailLines = content.detail && content.detail.length > 0 ? wrap(content.detail, cols) : [];

  // A blank row between blocks, but only where there is something on both sides.
  const blocks: string[][] = [];
  if (headlineLines.length > 0) blocks.push(headlineLines);
  if (metricLines.length > 0) blocks.push(metricLines);
  if (detailLines.length > 0) blocks.push(detailLines);

  const contentRows = blocks.reduce((sum, b) => sum + b.length, 0);
  const separators = Math.max(0, blocks.length - 1);
  const neededRows = contentRows + separators;

  if (neededRows > rows) {
    return { overflow: true, neededRows, availableRows: rows };
  }

  // Assemble, vertically centered. A frame pinned to the top of a 6-row board
  // with three blank rows underneath looks like a rendering bug.
  const laid: string[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) laid.push('');
    laid.push(...block);
  });

  const topPad = Math.floor((rows - laid.length) / 2);
  const grid: number[][] = [];

  for (let r = 0; r < rows; r += 1) {
    const line = laid[r - topPad];
    if (line === undefined) {
      grid.push(new Array<number>(cols).fill(BLANK));
      continue;
    }
    grid.push(renderRow(line, cols, isNote));
  }

  // Place the status chip at the start of the headline's first row.
  if (hasChip && headlineLines.length > 0) {
    const headlineRowIndex = topPad; // headline is always the first block
    const row = grid[headlineRowIndex];
    if (row !== undefined) {
      const chipName = STATUS_CHIP[content.status as Exclude<Status, 'none'>];
      // Re-render that row left-aligned from column 2 so the chip cannot
      // collide with centered text.
      const text = headlineLines[0] ?? '';
      const rendered = renderRow(text, headlineWidth, isNote);
      row[0] = CHIP[chipName];
      row[1] = BLANK;
      for (let c = 0; c < headlineWidth; c += 1) {
        row[c + 2] = rendered[c] ?? BLANK;
      }
    }
  }

  return { codes: grid, lines: grid.map((row) => decodeLine(row, isNote)) };
}

/** Center a line and encode it. Centering reads best on a wall-mounted board. */
function renderRow(line: string, cols: number, isNote: boolean): number[] {
  const clipped = line.slice(0, cols);
  const pad = Math.floor((cols - clipped.length) / 2);
  const padded = ' '.repeat(Math.max(0, pad)) + clipped;
  return encodeLine(padded.padEnd(cols, ' ').slice(0, cols), isNote);
}

/**
 * One metric per row: label hard left, value hard right.
 *
 * Right-aligning the values is what makes a stack of metrics scannable; a
 * centered grid of numbers has no common edge for the eye to follow.
 */
function formatMetric(metric: Metric, cols: number): string {
  const label = metric.label.trim();
  const value = metric.value.trim();
  const gap = cols - label.length - value.length;

  if (gap >= 1) return label + ' '.repeat(gap) + value;

  // Does not fit on one row. Return it over-long and let composeFrame's width
  // clipping and the solver's metric compression deal with it, rather than
  // silently dropping the label here.
  return `${label} ${value}`;
}

/** A frame of all blanks, used to clear the board. */
export function blankFrame(geometry: Geometry = FLAGSHIP): Frame {
  const isNote = isNoteGeometry(geometry);
  const codes = Array.from({ length: geometry.rows }, () =>
    new Array<number>(geometry.cols).fill(BLANK),
  );
  return { codes, lines: codes.map((row) => decodeLine(row, isNote)) };
}

/** Stable hash of a frame, for the coexistence comparison. */
export function hashFrame(codes: number[][]): string {
  // FNV-1a over the flattened grid. Cheap, no async, and only ever compared
  // against another hash produced here, so cryptographic strength is not the
  // property that matters - stability is.
  let hash = 0x811c9dc5;
  for (const row of codes) {
    for (const code of row) {
      hash ^= code & 0xff;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0xff; // row delimiter, so [[1,2],[3]] and [[1],[2,3]] differ
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Render a frame as text art with a border, for `preview` tool output. */
export function toTextArt(frame: Frame, cols = FLAGSHIP.cols): string {
  const border = `+${'-'.repeat(cols)}+`;
  const body = frame.lines.map((line) => `|${line.padEnd(cols, ' ').slice(0, cols)}|`);
  return [border, ...body, border].join('\n');
}
