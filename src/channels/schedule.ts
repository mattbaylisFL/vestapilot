/**
 * When a channel next runs. Pure: no clock of its own.
 */

import { localTime } from '../core/time.js';
import type { Schedule } from './define.js';

/** An interval channel may not run more often than this. */
export const MIN_INTERVAL_MINUTES = 15;

const AT = /^([01]\d|2[0-3]):([0-5]\d)$/;
const EVERY = /^(\d{1,4})(m|h)$/;

/** The interval in minutes, or null when the text is not a valid interval. */
export function everyMinutes(every: string): number | null {
  const match = EVERY.exec(every.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * (match[2] === 'h' ? 60 : 1);
  return minutes >= MIN_INTERVAL_MINUTES && minutes <= 24 * 60 ? minutes : null;
}

/** Why a schedule is not acceptable, or null when it is. */
export function scheduleProblem(schedule: Schedule): string | null {
  if ('every' in schedule) {
    return everyMinutes(schedule.every) === null
      ? `"every" must look like 30m or 2h, from ${MIN_INTERVAL_MINUTES}m to 24h`
      : null;
  }
  if (!Array.isArray(schedule.at) || schedule.at.length === 0) return '"at" needs at least one time';
  if (schedule.at.length > 24) return '"at" takes at most 24 times';
  const bad = schedule.at.find((time) => !AT.test(time));
  return bad === undefined ? null : `"${bad}" is not a time of day like 07:00`;
}

/**
 * The first run strictly after `after`, in epoch milliseconds.
 *
 * Times of day are in the owner's timezone and are found by asking how far
 * away each one is on the local clock, so there is no offset arithmetic to
 * get wrong. On the two days a year the clocks change, a run can land an hour
 * off; it corrects itself on the next one.
 */
export function nextRun(schedule: Schedule, after: number, timezone: string): number {
  if ('every' in schedule) {
    const step = (everyMinutes(schedule.every) ?? 60) * 60_000;
    // Aligned to the clock, so "every 30m" means on the hour and half hour.
    return Math.floor(after / step) * step + step;
  }

  const startOfMinute = Math.floor(after / 60_000) * 60_000;
  const nowMinutes = localTime(startOfMinute, timezone).minutesOfDay;
  let best = 24 * 60;
  for (const time of schedule.at) {
    const match = AT.exec(time);
    if (!match) continue;
    let delta = Number(match[1]) * 60 + Number(match[2]) - nowMinutes;
    if (delta <= 0) delta += 24 * 60;
    best = Math.min(best, delta);
  }
  return startOfMinute + best * 60_000;
}
