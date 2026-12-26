/**
 * Vestaboard character set.
 *
 * The board is a split-flap: each cell can only show one of 71 physical flaps.
 * Everything a fit solver does downstream depends on knowing exactly which
 * characters survive, so this module is the ground truth for the rest of the
 * pipeline and holds no layout logic of its own.
 *
 * Codes confirmed against docs.vestaboard.com/docs/charactercodes.
 * Note the gaps at 43, 45, 51, 57, 58 and 61 - those flaps do not exist.
 *
 * Code 62 is the one code whose physical meaning is NOT universal, confirmed
 * against the same docs: the Flagship's flap at that position is a degree
 * sign, the Note's is an actual heart. Everything else is identical across
 * both models. This was missed for a while - PUNCTUATION used to map the
 * degree sign to 62 unconditionally, which is right for a Flagship and wrong
 * for a Note (a real Note showing 62 shows a heart, not a degree sign, so any
 * content with a literal '°' bound for a Note would have silently
 * rendered as a heart on the physical wall). Every function below that turns
 * text into codes or back therefore takes `isNote`, defaulting to false
 * (the Flagship behavior, unchanged for every caller that predates this).
 */

export const BLANK = 0;

/** The one code whose physical meaning differs by board model. */
const DEGREE_OR_HEART_CODE = 62;

/** Color chips. One chip is worth more than spelling a status word. */
export const CHIP = {
  red: 63,
  orange: 64,
  yellow: 65,
  green: 66,
  blue: 67,
  violet: 68,
  white: 69,
  black: 70,
  filled: 71,
} as const;

export type ChipName = keyof typeof CHIP;

/** Character -> code, for everything that is not a letter or digit. */
const PUNCTUATION: Record<string, number> = {
  ' ': BLANK,
  '!': 37,
  '@': 38,
  '#': 39,
  $: 40,
  '(': 41,
  ')': 42,
  '-': 44,
  '+': 46,
  '&': 47,
  '=': 48,
  ';': 49,
  ':': 50,
  "'": 52,
  '"': 53,
  '%': 54,
  ',': 55,
  '.': 56,
  '/': 59,
  '?': 60,
  // Code 62 itself is NOT in this table - its meaning depends on the board
  // model, so it is handled explicitly in isEncodable/encodeChar/decodeChar
  // rather than as a fixed entry here. See the file header.
};

/**
 * Characters with no flap of their own that have an honest equivalent.
 *
 * The rule applied throughout: only substitute where a reader would not notice
 * the difference. Anything that would change meaning is left to fail loudly as
 * unmappable rather than silently becoming something else.
 */
const SUBSTITUTIONS: Record<string, string> = {
  // Quotes and dashes. Word processors and LLM output are full of these.
  '\u2018': "'", // left single quote
  '\u2019': "'", // right single quote / apostrophe
  '\u201A': "'",
  '\u201B': "'",
  '\u201C': '"', // left double quote
  '\u201D': '"', // right double quote
  '\u201E': '"',
  '\u2032': "'", // prime
  '\u2033': '"', // double prime
  '\u2013': '-', // en dash
  '\u2014': '-', // em dash
  '\u2015': '-',
  '\u2010': '-',
  '\u2011': '-',
  '\u2212': '-', // minus sign
  '\u00AD': '', // soft hyphen: delete, it is invisible by design

  // Spacing that should collapse to a plain space rather than vanish.
  '\u00A0': ' ', // non-breaking space
  '\u2007': ' ',
  '\u2009': ' ', // thin space
  '\u200A': ' ',
  '\u202F': ' ',
  '\u2002': ' ',
  '\u2003': ' ', // em space
  '\t': ' ',
  '\u200B': '', // zero-width space: delete
  '\uFEFF': '',
  '\uFE0F': '', // variation selector-16: invisible, delete rather than let it
                // block the heart character right before it in the common
                // red-heart emoji from matching on a Note (see below).

  // Symbols with a legible ASCII rendering.
  '\u2026': '...', // ellipsis
  '\u2022': '.', // bullet
  '\u00B7': '.', // middle dot
  '\u2192': '->',
  '\u2190': '<-',
  '\u00D7': 'X', // multiplication sign
  '\u00F7': '/',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2260': '/=',
  '\u00BD': '1/2',
  '\u00BC': '1/4',
  '\u00BE': '3/4',
  '\u2122': 'TM',
  '\u00A9': '(C)',
  '\u00AE': '(R)',

  // Currency. The board only has a dollar flap, so anything else is spelled out
  // rather than silently redenominated - turning EUR into $ would be a lie.
  '\u00A2': 'C',
  '\u00A3': 'GBP',
  '\u20AC': 'EUR',
  '\u00A5': 'JPY',

  // Characters that read as punctuation but have no flap.
  '_': '-',
  '*': '.',
  '[': '(',
  ']': ')',
  '{': '(',
  '}': ')',
  '<': '(',
  '>': ')',
  '|': '/',
  '\\': '/',
  '`': "'",
  '~': '-',
  '^': '.',
};

/** Latin letters with diacritics fold to their base letter. */
function stripDiacritics(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036F]/g, '');
}

export interface NormalizeResult {
  /** The normalized string, guaranteed to contain only encodable characters. */
  text: string;
  /** Distinct characters that had to be substituted, for the fit report. */
  substituted: string[];
  /** Distinct characters that could not be represented and were dropped. */
  dropped: string[];
}

/**
 * The two heart characters people actually type or an LLM actually emits for
 * "heart" intent, mapped to the Note's real heart flap. Deliberately narrow:
 * this is not "every heart-colored emoji means the same thing", it is the
 * same kind of honest typographic equivalence SUBSTITUTIONS already draws
 * elsewhere (curly quotes to straight ones) applied to the one symbol that
 * now has a genuine physical flap to be equivalent TO, on a Note specifically.
 */
const HEART_INPUT_CHARS = new Set(['\u2665', '\u2764']); // BLACK HEART SUIT, HEAVY BLACK HEART

/**
 * Cast arbitrary text into something the board can physically display.
 *
 * Uppercases (the board has no lowercase flaps), applies substitutions, folds
 * diacritics, and reports anything it had to drop. Dropping is reported rather
 * than silent because the caller is an agent that can retry with better input -
 * that feedback loop is the whole reason every call returns a fit report.
 *
 * `isNote` matters here for both directions of the one model-specific code:
 * a literal degree sign has no honest equivalent on a Note (its only flap at
 * that position is a heart, so encoding a temperature onto it would silently
 * become a heart) and is dropped rather than mis-rendered; a heart character
 * has no equivalent on a Flagship and is dropped there for the same reason,
 * in each case matching the "drop rather than lie" rule this file already
 * applies to currency and emoji.
 */
export function normalizeText(input: string, isNote = false): NormalizeResult {
  const substituted = new Set<string>();
  const dropped = new Set<string>();
  let out = '';

  // Apply multi-character substitutions before the per-character walk, so an
  // ellipsis becomes "..." rather than being dropped a character at a time.
  for (const char of Array.from(input)) {
    const sub = SUBSTITUTIONS[char];
    if (sub !== undefined) {
      substituted.add(char);
      out += sub;
      continue;
    }
    out += char;
  }

  out = out.toUpperCase();

  let result = '';
  for (const char of Array.from(out)) {
    if (isEncodable(char, isNote)) {
      result += char;
      continue;
    }

    // Second chance: fold a diacritic and see whether the base letter encodes.
    const folded = stripDiacritics(char).toUpperCase();
    if (folded.length > 0 && Array.from(folded).every((c) => isEncodable(c, isNote))) {
      substituted.add(char);
      result += folded;
      continue;
    }

    // Genuinely unrepresentable: emoji, CJK, symbols with no honest equivalent.
    dropped.add(char);
  }

  return {
    text: result,
    substituted: [...substituted],
    dropped: [...dropped],
  };
}

/** Can this single character be shown on a flap? */
export function isEncodable(char: string, isNote = false): boolean {
  if (char >= 'A' && char <= 'Z') return true;
  if (char >= '0' && char <= '9') return true;
  if (char === '\u00b0') return !isNote; // degree sign: Flagship only
  if (HEART_INPUT_CHARS.has(char)) return isNote; // heart: Note only
  return Object.prototype.hasOwnProperty.call(PUNCTUATION, char);
}

/**
 * Encode one already-normalized character to its flap code.
 * Returns null for anything unencodable; callers should have normalized first.
 */
export function encodeChar(char: string, isNote = false): number | null {
  if (char >= 'A' && char <= 'Z') {
    return char.charCodeAt(0) - 64; // A -> 1
  }
  if (char >= '1' && char <= '9') {
    return char.charCodeAt(0) - 49 + 27; // 1 -> 27
  }
  if (char === '0') return 36; // zero sits after nine, not before one
  if (char === '\u00b0') return isNote ? null : DEGREE_OR_HEART_CODE;
  if (HEART_INPUT_CHARS.has(char)) return isNote ? DEGREE_OR_HEART_CODE : null;
  const punct = PUNCTUATION[char];
  return punct === undefined ? null : punct;
}

/** Decode a flap code back to a character, for previews and history rendering. */
export function decodeChar(code: number, isNote = false): string {
  if (code === BLANK) return ' ';
  if (code >= 1 && code <= 26) return String.fromCharCode(64 + code);
  if (code >= 27 && code <= 35) return String.fromCharCode(49 + (code - 27));
  if (code === 36) return '0';
  if (code === DEGREE_OR_HEART_CODE) return isNote ? '\u2665' : '\u00b0';
  for (const [char, value] of Object.entries(PUNCTUATION)) {
    if (value === code) return char;
  }
  // Color chips have no textual form. A filled block reads better in a preview
  // than a space, and makes chip placement visible in text art.
  if (code >= 63 && code <= 71) return '\u2588';
  return ' ';
}

/** Encode a whole normalized line. Unencodable characters become blanks. */
export function encodeLine(line: string, isNote = false): number[] {
  return Array.from(line).map((char) => encodeChar(char, isNote) ?? BLANK);
}

/** Decode a row of codes back to a string, for previews. */
export function decodeLine(codes: number[], isNote = false): string {
  return codes.map((code) => decodeChar(code, isNote)).join('');
}
