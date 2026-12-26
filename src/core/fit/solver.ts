/**
 * The fit solver.
 *
 * A deterministic ladder. Each rung gives up slightly more information than the
 * last, and the solver stops at the first rung that fits, so content only loses
 * what it actually had to. If every rung fails it returns a structured
 * `cannot_fit` rather than posting garbage - an agent can act on a named reason,
 * it cannot act on a truncated wall.
 *
 * No model call anywhere in here. Everything is pure and synchronous.
 *
 * ORDERING NOTE, worth reading before changing it. Compression (which keeps
 * the information) always precedes dropping (which discards it), and among
 * the things that get dropped, detail goes first.
 */

import { normalizeText } from './charset.js';
import { abbreviate, compressNumbers, normalizeWhitespace, truncate } from './transforms.js';
import {
  composeFrame,
  isOverflow,
  isNoteGeometry,
  FLAGSHIP,
  type Content,
  type Frame,
  type Geometry,
  type Metric,
} from './layout.js';

/**
 * Named rungs, in the order the ladder climbs them.
 *
 * Whitespace and charset normalization are deliberately NOT rungs - they run
 * unconditionally before the ladder, because neither is a response to running
 * out of room. See the comment in solve().
 */
export type Rung =
  | 'verbatim'
  | 'abbreviate'
  | 'compress_metrics'
  | 'drop_detail'
  | 'drop_metrics'
  | 'truncate_headline';

/** Rungs that discard information rather than merely shortening its encoding. */
const LOSSY_RUNGS: readonly Rung[] = ['drop_detail', 'drop_metrics', 'truncate_headline'];

export interface FitReport {
  /** The rung that produced the posted frame. */
  resolvedAt: Rung;
  /** Every transformation applied, in order, in plain language. */
  transformations: string[];
  /** Characters that had no flap and were dropped entirely. */
  droppedCharacters: string[];
  /** True when something the caller supplied did not survive. */
  lossy: boolean;
}

export interface FitSuccess {
  ok: true;
  frame: Frame;
  report: FitReport;
}

export interface FitFailure {
  ok: false;
  reason: 'cannot_fit' | 'empty_content';
  /** Plain-language explanation written for the calling agent to act on. */
  message: string;
  /** What was tried, so a retry is informed rather than a guess. */
  transformations: string[];
  /** Best-effort shortest form reached, so the caller can see how close it got. */
  closestAttempt?: string;
}

export type FitResult = FitSuccess | FitFailure;

export function solve(input: Content, geometry: Geometry = FLAGSHIP): FitResult {
  const transformations: string[] = [];
  const dropped = new Set<string>();
  const isNote = isNoteGeometry(geometry);

  let content = cloneContent(input);
  if (isEmpty(content)) {
    return {
      ok: false,
      reason: 'empty_content',
      message: 'No content to post. headline is required and must be non-empty.',
      transformations,
    };
  }

  // --- Preconditions, not rungs ---------------------------------------------
  // Whitespace and charset normalization run ALWAYS, before the ladder starts.
  //
  // They belong here rather than in the ladder because neither is about size.
  // Charset normalization is about physical representability: a flap either
  // exists for a character or it does not, and that is true whether or not the
  // text would have fit. Treating it as a size rung meant short lowercase input
  // fit at "verbatim" and was then encoded with every unencodable letter
  // silently blanked - "leave by 8:40" posted as an almost empty board. That is
  // precisely the garbage-on-the-wall outcome this product exists to prevent,
  // so it is a precondition now and unrepresentable characters can never reach
  // the encoder.
  content = mapText(content, (text) => {
    const spaced = normalizeWhitespace(text);
    spaced.notes.forEach((n) => pushOnce(transformations, n));

    const cast = normalizeText(spaced.text, isNote);
    cast.dropped.forEach((c) => dropped.add(c));
    if (cast.substituted.length > 0) {
      pushOnce(transformations, `substituted unsupported characters: ${cast.substituted.join(' ')}`);
    }
    if (cast.dropped.length > 0) {
      pushOnce(transformations, `dropped characters with no flap: ${cast.dropped.join(' ')}`);
    }
    return cast.text;
  });

  if (isEmpty(content)) {
    return {
      ok: false,
      reason: 'cannot_fit',
      message:
        'Nothing survived character normalization. The board can only show A-Z, 0-9 and basic punctuation, so text that is entirely emoji or non-Latin script has nothing to render.',
      transformations,
      closestAttempt: '',
    };
  }

  // --- Rung 1: verbatim -----------------------------------------------------
  // "Verbatim" means no size reduction was needed. Most well-formed short posts
  // stop here.
  let attempt = composeFrame(content, geometry);
  if (!isOverflow(attempt)) {
    return success(attempt, 'verbatim', transformations, dropped);
  }

  // --- Rung 2: abbreviate ---------------------------------------------------
  // Still lossless to a reader: MINUTES and MIN mean the same thing.
  content = mapText(content, (text) => {
    const abbreviated = abbreviate(text);
    abbreviated.notes.forEach((n) => pushOnce(transformations, n));
    const compressed = compressNumbers(abbreviated.text);
    compressed.notes.forEach((n) => pushOnce(transformations, n));
    return compressed.text;
  });

  attempt = composeFrame(content, geometry);
  if (!isOverflow(attempt)) {
    return success(attempt, 'abbreviate', transformations, dropped);
  }

  // --- Rung 5: compress metrics ---------------------------------------------
  // Compression before deletion: shorten the labels and pack pairs onto shared
  // rows before considering throwing any of it away.
  if ((content.metrics?.length ?? 0) > 0) {
    const compacted = compressMetrics(content.metrics as Metric[], geometry.cols);
    if (compacted.changed) {
      content = { ...content, metrics: compacted.metrics };
      pushOnce(transformations, 'compressed metric labels');
      attempt = composeFrame(content, geometry);
      if (!isOverflow(attempt)) {
        return success(attempt, 'compress_metrics', transformations, dropped);
      }
    }
  }

  // --- Rung 6: drop detail --------------------------------------------------
  // The first genuinely lossy rung. `detail` is documented to the model as the
  // first thing dropped, so a caller who put something load-bearing there was
  // told not to.
  if (content.detail !== undefined && content.detail.length > 0) {
    content = { ...content, detail: undefined };
    pushOnce(transformations, 'dropped detail');
    attempt = composeFrame(content, geometry);
    if (!isOverflow(attempt)) {
      return success(attempt, 'drop_detail', transformations, dropped);
    }
  }

  // --- Rung 7: drop metrics, lowest-value first -----------------------------
  // Trailing metrics go before leading ones: a caller that supplied four
  // ordered metrics put the important one first.
  while ((content.metrics?.length ?? 0) > 0) {
    const metrics = (content.metrics as Metric[]).slice(0, -1);
    const removed = (content.metrics as Metric[])[content.metrics!.length - 1];
    content = { ...content, metrics: metrics.length > 0 ? metrics : undefined };
    pushOnce(transformations, `dropped metric ${removed?.label ?? ''}`.trim());
    attempt = composeFrame(content, geometry);
    if (!isOverflow(attempt)) {
      return success(attempt, 'drop_metrics', transformations, dropped);
    }
  }

  // --- Rung 8: truncate headline -------------------------------------------
  // Last resort. The headline is the one thing guaranteed to survive in some
  // form, because a board showing a shortened headline still communicates.
  const maxHeadline = geometry.rows * geometry.cols;
  for (let limit = maxHeadline; limit > 0; limit = Math.floor(limit / 2)) {
    const shortened = truncate(content.headline, limit);
    const candidate: Content = { ...content, headline: shortened.text };
    const framed = composeFrame(candidate, geometry);
    if (!isOverflow(framed)) {
      shortened.notes.forEach((n) => pushOnce(transformations, n));
      return success(framed, 'truncate_headline', transformations, dropped);
    }
  }

  return {
    ok: false,
    reason: 'cannot_fit',
    message: `Content will not fit a ${geometry.rows}x${geometry.cols} board even after abbreviation, dropping detail and metrics, and truncating the headline. Send a shorter headline.`,
    transformations,
    closestAttempt: content.headline.slice(0, geometry.cols),
  };
}

// ---------------------------------------------------------------------------

function success(
  frame: Frame,
  resolvedAt: Rung,
  transformations: string[],
  dropped: Set<string>,
): FitSuccess {
  return {
    ok: true,
    frame,
    report: {
      resolvedAt,
      transformations: [...transformations],
      droppedCharacters: [...dropped],
      // Lossy means the caller's meaning was reduced, not merely re-encoded.
      // Uppercasing and swapping a curly apostrophe are not losses; dropping a
      // metric, the detail, or half the headline is - and so is any character
      // that had no flap at all.
      lossy: dropped.size > 0 || LOSSY_RUNGS.includes(resolvedAt),
    },
  };
}

function cloneContent(content: Content): Content {
  return {
    headline: content.headline ?? '',
    status: content.status,
    metrics: content.metrics ? content.metrics.map((m) => ({ ...m })) : undefined,
    detail: content.detail,
  };
}

function isEmpty(content: Content): boolean {
  const hasHeadline = content.headline.trim().length > 0;
  const hasMetrics = (content.metrics?.length ?? 0) > 0;
  const hasDetail = (content.detail ?? '').trim().length > 0;
  return !hasHeadline && !hasMetrics && !hasDetail;
}

/** Apply a text transform across every string field of the content. */
function mapText(content: Content, fn: (text: string) => string): Content {
  return {
    ...content,
    headline: fn(content.headline),
    detail: content.detail === undefined ? undefined : fn(content.detail),
    metrics: content.metrics?.map((m) => ({ label: fn(m.label), value: fn(m.value) })),
  };
}

function pushOnce(list: string[], note: string): void {
  if (note.length > 0 && !list.includes(note)) list.push(note);
}

/**
 * Shrink metric labels so a label/value pair fits one row.
 *
 * Vowel-dropping is applied only to the label, never the value: "DEPLOY TIME"
 * losing its vowels is still readable in context, a mangled number is not.
 */
function compressMetrics(metrics: Metric[], cols: number): { metrics: Metric[]; changed: boolean } {
  let changed = false;

  const out = metrics.map((metric) => {
    const value = metric.value.trim();
    let label = metric.label.trim();
    const budget = cols - value.length - 1;

    if (label.length <= budget) return { label, value };

    // Drop interior vowels, keeping the first letter of each word.
    const squeezed = label
      .split(' ')
      .map((word) => (word.length <= 2 ? word : word[0] + word.slice(1).replace(/[AEIOU]/g, '')))
      .join(' ');

    if (squeezed.length <= budget && squeezed.length < label.length) {
      changed = true;
      return { label: squeezed, value };
    }

    // Still too long: hard-clip the label. The value is what carries meaning.
    if (budget > 0 && budget < label.length) {
      changed = true;
      label = label.slice(0, budget);
    }
    return { label, value };
  });

  return { metrics: out, changed };
}
