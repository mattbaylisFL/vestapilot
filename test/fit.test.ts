import { describe, expect, it } from 'vitest';

import { CHIP, decodeChar, decodeLine, encodeChar, encodeLine, normalizeText } from '../src/core/fit/charset.js';
import { abbreviate, compressNumbers, truncate, wrap } from '../src/core/fit/transforms.js';
import { composeFrame, hashFrame, isOverflow, FLAGSHIP, NOTE } from '../src/core/fit/layout.js';
import { solve } from '../src/core/fit/solver.js';
import { composeWelcome } from '../src/core/fit/welcome.js';

describe('charset', () => {
  it('encodes letters, digits and punctuation to the documented flap codes', () => {
    expect(encodeChar('A')).toBe(1);
    expect(encodeChar('Z')).toBe(26);
    // Digits are 1-9 then 0, not 0-9. Getting this backwards shifts every number.
    expect(encodeChar('1')).toBe(27);
    expect(encodeChar('9')).toBe(35);
    expect(encodeChar('0')).toBe(36);
    expect(encodeChar(' ')).toBe(0);
    expect(encodeChar('!')).toBe(37);
    expect(encodeChar('?')).toBe(60);
  });

  it('round-trips an encoded line', () => {
    const line = 'LEAVE BY 8:40';
    expect(decodeLine(encodeLine(line))).toBe(line);
  });

  it('uppercases, since the board has no lowercase flaps', () => {
    expect(normalizeText('leave by 8:40').text).toBe('LEAVE BY 8:40');
  });

  it('substitutes smart quotes and dashes rather than dropping them', () => {
    const result = normalizeText('IT’S 9–10 — “GO”');
    expect(result.text).toBe("IT'S 9-10 - \"GO\"");
    expect(result.dropped).toHaveLength(0);
  });

  it('folds accented letters to their base letter', () => {
    expect(normalizeText('CAFÉ RÜCKBLICK').text).toBe('CAFE RUCKBLICK');
  });

  it('reports emoji as dropped instead of silently swallowing them', () => {
    const result = normalizeText('SHIP IT 🚀');
    expect(result.text.trim()).toBe('SHIP IT');
    expect(result.dropped).toContain('🚀');
  });

  it('spells out currencies rather than redenominating them to dollars', () => {
    // Turning EUR into $ would change the meaning, which is never an acceptable fit.
    expect(normalizeText('€50').text).toBe('EUR50');
    expect(normalizeText('£50').text).toBe('GBP50');
  });

  // Code 62 is the one flap whose physical meaning is not universal, confirmed
  // against docs.vestaboard.com/docs/characterCodes: a degree sign on a
  // Flagship, an actual heart on a Note. Missing this once meant any content
  // bound for a Note containing a literal '°' would silently render as a
  // heart on the physical wall - a degree sign has no honest Note equivalent,
  // so it must be DROPPED there, not mis-encoded.
  it('encodes the degree sign on a Flagship but drops it on a Note', () => {
    expect(encodeChar('°')).toBe(62);
    expect(encodeChar('°', true)).toBeNull();
    expect(normalizeText('72°F').text).toBe('72°F');
    expect(normalizeText('72°F', true).text).toBe('72F');
    expect(normalizeText('72°F', true).dropped).toContain('°');
  });

  it('encodes a heart character on a Note but drops it on a Flagship', () => {
    expect(encodeChar('♥', true)).toBe(62);
    expect(encodeChar('❤', true)).toBe(62);
    expect(encodeChar('♥')).toBeNull();
    expect(normalizeText('♥', true).text).toBe('♥');
    expect(normalizeText('♥').dropped).toContain('♥');
  });

  it('decodes 62 as the degree sign on a Flagship and a heart on a Note', () => {
    expect(decodeChar(62)).toBe('°');
    expect(decodeChar(62, true)).toBe('♥');
  });

  it('drops the invisible emoji variation selector without it blocking the heart before it', () => {
    // The common red-heart emoji is TWO code points: the heart, then U+FE0F.
    // Array.from splits them, so if the selector were not deleted first it
    // would fail the second-chance diacritic fold and get reported as a
    // separate dropped character even though the heart right before it matched.
    const result = normalizeText('❤️', true);
    expect(result.text).toBe('❤');
    expect(result.dropped).toHaveLength(0);
  });
});

describe('transforms', () => {
  it('abbreviates only on word boundaries', () => {
    expect(abbreviate('12 MINUTES').text).toBe('12 MIN');
    // Must not corrupt the inside of a longer word.
    expect(abbreviate('MINUTEMAN').text).toBe('MINUTEMAN');
  });

  it('compresses large numbers but leaves years and small prices alone', () => {
    expect(compressNumbers('1,240,000 ROWS').text).toBe('1.2M ROWS');
    expect(compressNumbers('2026 REVIEW').text).toBe('2026 REVIEW');
    expect(compressNumbers('$2500').text).toBe('$2500');
  });

  it('keeps the sign on a percentage', () => {
    // Dropping a minus turns a regression into an improvement: the one numeric
    // error that actively misinforms rather than merely shortening.
    expect(compressNumbers('-12.0%').text).toContain('-12%');
  });

  it('wraps at word boundaries and splits words longer than the row', () => {
    expect(wrap('LEAVE BY 8:40 RAIN AFTER 3PM', 13)).toEqual(['LEAVE BY 8:40', 'RAIN AFTER', '3PM']);
    expect(wrap('SUPERCALIFRAGILISTIC', 8)).toEqual(['SUPERCAL', 'IFRAGILI', 'STIC']);
  });

  it('truncates at a word boundary when one is close to the limit', () => {
    expect(truncate('DEPLOY FINISHED OK', 11).text).toBe('DEPLOY');
  });
});

describe('layout', () => {
  it('composes a frame at exactly the board geometry', () => {
    const result = composeFrame({ headline: 'GOOD MORNING' });
    expect(isOverflow(result)).toBe(false);
    if (isOverflow(result)) return;
    expect(result.codes).toHaveLength(6);
    result.codes.forEach((row) => expect(row).toHaveLength(22));
  });

  it('reports overflow instead of truncating on its own', () => {
    // Blind truncation is the failure mode the product exists to prevent, so
    // layout must never do it silently - it hands the decision to the ladder.
    const result = composeFrame({
      headline: 'A'.repeat(40),
      detail: 'B'.repeat(200),
      metrics: [
        { label: 'ONE', value: '1' },
        { label: 'TWO', value: '2' },
        { label: 'THREE', value: '3' },
      ],
    });
    expect(isOverflow(result)).toBe(true);
  });

  it('places a status chip without colliding with the headline text', () => {
    const result = composeFrame({ headline: 'DEPLOY OK', status: 'ok' });
    if (isOverflow(result)) throw new Error('unexpected overflow');
    const chipRow = result.codes.find((row) => row[0] === 66); // green
    expect(chipRow).toBeDefined();
    expect(chipRow?.[1]).toBe(0); // a blank gutter between chip and text
    expect(decodeLine(chipRow as number[]).trim()).toContain('DEPLOY OK');
  });

  it('hashes frames stably and distinguishes different row groupings', () => {
    const a = composeFrame({ headline: 'HELLO' });
    const b = composeFrame({ headline: 'HELLO' });
    const c = composeFrame({ headline: 'HELLO THERE' });
    if (isOverflow(a) || isOverflow(b) || isOverflow(c)) throw new Error('unexpected overflow');
    expect(hashFrame(a.codes)).toBe(hashFrame(b.codes));
    expect(hashFrame(a.codes)).not.toBe(hashFrame(c.codes));
  });
});

describe('welcome', () => {
  it('names the product and fits a Flagship exactly, with a heart drawn in red chips', () => {
    const frame = composeWelcome(FLAGSHIP);
    expect(frame.codes).toHaveLength(FLAGSHIP.rows);
    for (const row of frame.codes) expect(row).toHaveLength(FLAGSHIP.cols);

    expect(frame.lines.join(' ')).toContain('VESTAPILOT');

    // The glyph has to have real extent in both directions, or it reads as a
    // stray red mark rather than a shape.
    const rowsWithRed = frame.codes.filter((row) => row.includes(CHIP.red));
    const redCols = frame.codes.flatMap((row) =>
      row.map((code, i) => (code === CHIP.red ? i : -1)).filter((i) => i >= 0),
    );
    expect(rowsWithRed.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...redCols) - Math.min(...redCols)).toBeGreaterThanOrEqual(4);
  });

  it('uses the Note real heart flap rather than an approximation', () => {
    // Code 62 on a Note is confirmed (docs.vestaboard.com/docs/characterCodes)
    // to be an actual heart glyph, not a color chip - unlike the Flagship,
    // which has no heart flap at all and has to approximate one in red chips.
    // This is what made the old red-chip-accent design on Note wrong to keep:
    // it was standing in for something the Note can show for real.
    const HEART_CODE = 62;
    const frame = composeWelcome(NOTE);
    expect(frame.codes).toHaveLength(NOTE.rows);
    for (const row of frame.codes) expect(row).toHaveLength(NOTE.cols);
    expect(frame.lines.join(' ')).toContain('VESTAPILOT');
    expect(frame.codes.flat()).toContain(HEART_CODE);
    // And NOT the red-chip approximation - that would mean both models ended
    // up drawing the same fallback despite the Note having the real thing.
    expect(frame.codes.flat()).not.toContain(CHIP.red);
  });

  it('falls back to a red accent only on a geometry that is short but not a recognized Note', () => {
    // A board this shape does not exist today, but the fallback path - for
    // anything too short for the Flagship's pixel glyph and not exactly a
    // Note - still needs to degrade to SOMETHING rather than throw.
    const frame = composeWelcome({ rows: 3, cols: 20 });
    expect(frame.lines.join(' ')).toContain('VESTAPILOT');
    expect(frame.codes.flat()).toContain(CHIP.red);
  });

  it('never lets the glyph run off the edge of a narrow board', () => {
    // Narrower than either real board type, as a margin-of-error check on the
    // centering math rather than a shape we expect to ship.
    const frame = composeWelcome({ rows: 6, cols: 8 });
    for (const row of frame.codes) {
      expect(row).toHaveLength(8);
      for (const code of row) expect(code).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('fit solver ladder', () => {
  it('resolves short content verbatim, applying nothing', () => {
    const result = solve({ headline: 'GAME DAY' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.resolvedAt).toBe('verbatim');
    expect(result.report.lossy).toBe(false);
  });

  it('climbs to charset normalization for lowercase input', () => {
    const result = solve({ headline: 'leave by 8:40' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.frame.lines.join('')).toContain('LEAVE BY 8:40');
  });

  it('drops detail before it drops metrics', () => {
    const result = solve({
      headline: 'DEPLOY FAILED',
      status: 'error',
      metrics: [
        { label: 'DURATION', value: '4M12S' },
        { label: 'TESTS', value: '204' },
      ],
      detail: 'The integration suite failed on the payments module after a timeout.',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.transformations).toContain('dropped detail');
    // Metrics must have survived - detail is documented as the first casualty.
    expect(result.frame.lines.join(' ')).toContain('204');
  });

  it('returns a structured cannot_fit rather than posting garbage', () => {
    const result = solve({ headline: '' , detail: '' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('empty_content');
  });

  it('fails with a named reason when content is entirely unrenderable', () => {
    const result = solve({ headline: '🚀🎉✨' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('cannot_fit');
    expect(result.message).toMatch(/emoji|non-Latin|nothing to render/i);
  });

  it('always produces a frame of exactly the board geometry when it succeeds', () => {
    // Property check across a spread of shapes: whatever the ladder does, the
    // thing handed to the board must be physically valid, or the write fails.
    const samples = [
      { headline: 'HI' },
      { headline: 'A'.repeat(30) },
      { headline: 'DEPLOY OK', status: 'ok' as const, metrics: [{ label: 'TIME', value: '4M' }] },
      { headline: 'X'.repeat(120), detail: 'Y'.repeat(300) },
      { headline: 'RAIN AFTER 3PM', detail: 'Bring the umbrella you left by the door.' },
    ];

    for (const sample of samples) {
      const result = solve(sample);
      if (!result.ok) continue;
      expect(result.frame.codes).toHaveLength(FLAGSHIP.rows);
      for (const row of result.frame.codes) {
        expect(row).toHaveLength(FLAGSHIP.cols);
        for (const code of row) {
          // Every code must be a real flap: 0-71 with the documented gaps.
          expect(code).toBeGreaterThanOrEqual(0);
          expect(code).toBeLessThanOrEqual(71);
        }
      }
    }
  });

  // The first live board this was tested against was a Note, not a Flagship, and
  // the whole pipeline had 6x22 baked in. Everything "worked" - connect returned
  // ok, the solver returned a frame, the arbiter posted - and the board showed
  // nothing, because a 6x22 grid is not a thing a 3x15 board can display. These
  // guard the two halves of that: geometry has to be threaded all the way down,
  // and the ladder has to actually engage harder on the smaller board.
  it('produces frames at the geometry it was given, not the default', () => {
    const result = solve({ headline: 'DEPLOY OK' }, NOTE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.frame.codes).toHaveLength(NOTE.rows);
    for (const row of result.frame.codes) expect(row).toHaveLength(NOTE.cols);
  });

  it('escalates further on a Note than on a Flagship for the same content', () => {
    // 22 columns holds this headline verbatim; 15 does not. If the geometry
    // argument were being ignored, both would resolve identically.
    const content = {
      headline: 'DEPLOYMENT FINISHED',
      metrics: [{ label: 'DURATION', value: '4 MINUTES' }],
      detail: 'All checks green on the release branch.',
    };

    const flagship = solve(content, FLAGSHIP);
    const note = solve(content, NOTE);
    expect(flagship.ok).toBe(true);
    expect(note.ok).toBe(true);
    if (!flagship.ok || !note.ok) return;

    const rungs = ['verbatim', 'abbreviate', 'compress_metrics', 'drop_detail', 'drop_metrics', 'truncate_headline'];
    expect(rungs).toContain(note.report.resolvedAt);
    expect(rungs.indexOf(note.report.resolvedAt)).toBeGreaterThan(
      rungs.indexOf(flagship.report.resolvedAt),
    );
  });

  it('fills every row of a Note, so nothing is silently clipped by the board', () => {
    const result = solve({ headline: 'HI' }, NOTE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Vestaboard rejects a POST whose grid is not exactly the board's shape, so
    // short content must still be padded to full height rather than sent as one row.
    expect(result.frame.codes.flat()).toHaveLength(NOTE.rows * NOTE.cols);
  });

  it('records every transformation so the agent can learn the pattern', () => {
    const result = solve({
      headline: 'DEPLOYMENT TO PRODUCTION SUCCEEDED IN 12 MINUTES 40 SECONDS',
      detail: 'All 1,240,000 rows migrated without error across every shard in the fleet.',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report.transformations.length).toBeGreaterThan(0);
    expect(result.report.transformations.join(' ')).toContain('PRODUCTION -> PROD');
  });

  it('never emits an unencodable character, whatever the input', () => {
    // Regression: charset normalization used to sit inside the ladder, so short
    // lowercase text fit at the verbatim rung and was then encoded with every
    // lowercase letter silently blanked - "leave by 8:40" posted as a nearly
    // empty board. Normalization is a precondition now, and this is the guard.
    const inputs = [
      'leave by 8:40',
      'Mixed Case Headline',
      'it’s a “quoted” thing',
      'café rückblick',
      'ship it \u{1F680} now',
    ];

    for (const headline of inputs) {
      const result = solve({ headline });
      expect(result.ok, `expected ${headline} to fit`).toBe(true);
      if (!result.ok) continue;

      const rendered = result.frame.lines.join('').trim();
      expect(rendered.length, `"${headline}" rendered blank`).toBeGreaterThan(0);
      // Nothing lowercase can survive to the board: there is no such flap.
      expect(rendered).not.toMatch(/[a-z]/);
    }

    // And the specific case that was broken, end to end.
    const fixed = solve({ headline: 'leave by 8:40' });
    if (!fixed.ok) throw new Error('expected a frame');
    expect(fixed.frame.lines.join('')).toContain('LEAVE BY 8:40');
  });
});
