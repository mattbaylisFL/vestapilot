/**
 * Local-time helpers for quiet hours and the daily cap.
 *
 * Everything user-facing here is expressed in the board's own timezone, not
 * UTC. Quiet hours that drift by an hour twice a year would be a bug the user
 * experiences as the board waking them up, so daylight saving is handled by
 * asking Intl rather than by arithmetic on offsets.
 */

export interface LocalTime {
  hour: number;
  minute: number;
  /** YYYY-MM-DD in the board's timezone, the key the daily cap counts against. */
  dateKey: string;
  minutesOfDay: number;
}

export function localTime(at: number, timezone: string): LocalTime {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(at));
  } catch {
    // An unknown timezone must not take the write path down. UTC is the safe
    // fallback: quiet hours may be wrong, but posts still work and the user can
    // see and fix the timezone on the owner page.
    return localTime(at, 'UTC');
  }

  const find = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
  // Intl renders midnight as hour 24 in some locales/engines; normalize it.
  const hour = Number(find('hour')) % 24;
  const minute = Number(find('minute'));

  return {
    hour,
    minute,
    dateKey: `${find('year')}-${find('month')}-${find('day')}`,
    minutesOfDay: hour * 60 + minute,
  };
}

function parseHM(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * Is `at` inside the quiet window? Handles the normal case where quiet hours
 * wrap midnight (22:00 to 07:00), which is what almost everyone will set.
 */
export function inQuietHours(
  at: number,
  quietStart: string,
  quietEnd: string,
  timezone: string,
): boolean {
  const start = parseHM(quietStart);
  const end = parseHM(quietEnd);
  if (start === null || end === null) return false;
  if (start === end) return false; // a zero-length window means "no quiet hours"

  const now = localTime(at, timezone).minutesOfDay;
  return start < end
    ? now >= start && now < end // same-day window, e.g. 01:00 to 05:00
    : now >= start || now < end; // wraps midnight, e.g. 22:00 to 07:00
}

/**
 * When does the current quiet window end? Used to defer an ambient write to
 * the moment it becomes postable rather than rejecting it.
 */
export function quietHoursEndAt(
  at: number,
  quietStart: string,
  quietEnd: string,
  timezone: string,
): number {
  if (!inQuietHours(at, quietStart, quietEnd, timezone)) return at;

  const end = parseHM(quietEnd);
  if (end === null) return at;

  const now = localTime(at, timezone);
  let deltaMinutes = end - now.minutesOfDay;
  if (deltaMinutes <= 0) deltaMinutes += 24 * 60; // the window ends tomorrow

  // Land a minute past the boundary so a rounding difference cannot re-defer.
  return at + (deltaMinutes + 1) * 60_000;
}
