/**
 * Lossy-but-honest text transforms used by the fit solver ladder.
 *
 * Every function here is deterministic and pure. Nothing in this file calls a
 * model: the whole point of the ladder is that fitting text to a wall is a
 * solved mechanical problem, and putting an LLM on the hot path would add
 * latency and nondeterminism to buy nothing.
 */

/**
 * Abbreviations, deliberately domain-scoped rather than general English.
 *
 * A general dictionary would happily turn "MOUNTAIN" into "MTN" in a sentence
 * about hiking and read as a typo. These are terms that appear in the kind of
 * status message an agent actually posts, where the short form is the form a
 * reader already expects. Grows by observation, not by importing a word list.
 */
const ABBREVIATIONS: Record<string, string> = {
  // Time
  MINUTES: 'MIN',
  MINUTE: 'MIN',
  SECONDS: 'SEC',
  SECOND: 'SEC',
  HOURS: 'HR',
  HOUR: 'HR',
  DAYS: 'D',
  TOMORROW: 'TMRW',
  TONIGHT: 'TONITE',
  MORNING: 'AM',
  EVENING: 'PM',
  MONDAY: 'MON',
  TUESDAY: 'TUE',
  WEDNESDAY: 'WED',
  THURSDAY: 'THU',
  FRIDAY: 'FRI',
  SATURDAY: 'SAT',
  SUNDAY: 'SUN',
  JANUARY: 'JAN',
  FEBRUARY: 'FEB',
  SEPTEMBER: 'SEPT',
  OCTOBER: 'OCT',
  NOVEMBER: 'NOV',
  DECEMBER: 'DEC',

  // Build and ops, the most likely agent vocabulary
  DEPLOYMENT: 'DEPLOY',
  DEPLOYED: 'DEPLOYED',
  PRODUCTION: 'PROD',
  STAGING: 'STG',
  SUCCESS: 'OK',
  SUCCEEDED: 'OK',
  SUCCESSFUL: 'OK',
  FAILED: 'FAIL',
  FAILURE: 'FAIL',
  ERROR: 'ERR',
  WARNING: 'WARN',
  REPOSITORY: 'REPO',
  PULL_REQUEST: 'PR',
  ENVIRONMENT: 'ENV',
  CONFIGURATION: 'CONFIG',
  DATABASE: 'DB',
  AVERAGE: 'AVG',
  MAXIMUM: 'MAX',
  MINIMUM: 'MIN',
  PERCENT: 'PCT',
  VERSION: 'V',
  BUILD: 'BUILD',

  // Household and calendar, the ambient vocabulary
  APPOINTMENT: 'APPT',
  MEETING: 'MTG',
  CALENDAR: 'CAL',
  TEMPERATURE: 'TEMP',
  WEATHER: 'WX',
  WITHOUT: 'W/O',
  WITH: 'W/',
  AND: '&',
  APARTMENT: 'APT',
  STREET: 'ST',
  AVENUE: 'AVE',
  APPROXIMATELY: 'APPROX',
  ESTIMATED: 'EST',
  DEPARTURE: 'DEP',
  ARRIVAL: 'ARR',
  DELIVERY: 'DLVRY',
  PACKAGE: 'PKG',
  GROCERIES: 'GROCERY',
};

export interface TransformResult {
  text: string;
  /** Human-readable notes for the fit report, e.g. "MINUTES -> MIN". */
  notes: string[];
}

/** Collapse runs of whitespace and trim. Always safe, always first. */
export function normalizeWhitespace(input: string): TransformResult {
  const text = input.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  return {
    text,
    notes: text === input ? [] : ['collapsed whitespace'],
  };
}

/**
 * Replace known long words with their conventional short forms.
 * Word-boundary matched so it cannot corrupt the inside of another word.
 */
export function abbreviate(input: string): TransformResult {
  const notes: string[] = [];
  let text = input;

  for (const [long, short] of Object.entries(ABBREVIATIONS)) {
    if (short.length >= long.length) continue;
    const pattern = new RegExp(`\\b${long.replace(/_/g, '[ _]')}\\b`, 'g');
    if (pattern.test(text)) {
      text = text.replace(pattern, short);
      notes.push(`${long} -> ${short}`);
    }
  }

  return { text, notes };
}

/**
 * Shorten numbers without changing what they mean.
 *
 * Percentages keep their sign because dropping a minus turns a regression into
 * an improvement, which is the one numeric error that actively misinforms.
 */
export function compressNumbers(input: string): TransformResult {
  const notes: string[] = [];
  let text = input;

  // Thousands separators first: 1,240,000 has to become 1240000 before the
  // magnitude rule below can see it as one number.
  text = text.replace(/\b(\d{1,3})(,\d{3})+\b/g, (match) => {
    const stripped = match.replace(/,/g, '');
    notes.push(`${match} -> ${stripped}`);
    return stripped;
  });

  // Magnitude suffixes. Only applied at 10000 and above, so a four-digit year
  // or a price like 2500 is left alone rather than becoming an unhelpful 2.5K.
  text = text.replace(/\b(\d{5,})\b/g, (match) => {
    const value = Number(match);
    if (!Number.isFinite(value)) return match;
    let out: string;
    if (value >= 1_000_000_000) out = `${trimZero(value / 1_000_000_000)}B`;
    else if (value >= 1_000_000) out = `${trimZero(value / 1_000_000)}M`;
    else out = `${trimZero(value / 1000)}K`;
    if (out.length >= match.length) return match;
    notes.push(`${match} -> ${out}`);
    return out;
  });

  // Durations: "4 minutes 12 seconds" and "4m 12s" both collapse to 4M12S.
  text = text.replace(
    /\b(\d+)\s*(?:M|MIN)\b[ ]*(\d+)\s*(?:S|SEC)\b/g,
    (match, m: string, s: string) => {
      const out = `${m}M${s}S`;
      if (out.length >= match.length) return match;
      notes.push(`${match} -> ${out}`);
      return out;
    },
  );

  // Trailing ".0" on a percentage or plain decimal buys nothing on a wall.
  text = text.replace(/\b(\d+)\.0+(?=%|\b)/g, (match, whole: string) => {
    notes.push(`${match} -> ${whole}`);
    return whole;
  });

  return { text, notes };
}

function trimZero(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Hard truncation, the last resort before giving up.
 *
 * Prefers to break at a word boundary when one is close enough to the limit
 * that the result still reads as a phrase rather than a severed word.
 */
export function truncate(input: string, limit: number): TransformResult {
  if (input.length <= limit) return { text: input, notes: [] };
  if (limit <= 0) return { text: '', notes: [`truncated to ${limit}`] };

  const hard = input.slice(0, limit);
  const lastSpace = hard.lastIndexOf(' ');
  // Prefer a word boundary whenever it keeps at least half the budget. On a
  // wall read from across a room, a whole short word beats a longer string
  // ending in a severed fragment: "DEPLOY" reads, "DEPLOY FINI" reads as a bug.
  const text = lastSpace >= Math.floor(limit * 0.5) ? hard.slice(0, lastSpace) : hard;

  return { text: text.trimEnd(), notes: [`truncated to ${text.trimEnd().length} chars`] };
}

/** Greedy word wrap to a column width. Words longer than the width are split. */
export function wrap(input: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];

  for (const paragraph of input.split('\n')) {
    let current = '';
    for (const word of paragraph.split(' ').filter((w) => w.length > 0)) {
      let token = word;

      // A single word longer than the whole row has to be broken somewhere.
      while (token.length > width) {
        if (current.length > 0) {
          lines.push(current);
          current = '';
        }
        lines.push(token.slice(0, width));
        token = token.slice(width);
      }

      if (current.length === 0) current = token;
      else if (current.length + 1 + token.length <= width) current += ` ${token}`;
      else {
        lines.push(current);
        current = token;
      }
    }
    lines.push(current);
  }

  // Drop trailing empties left by a trailing newline, but keep interior blanks.
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
