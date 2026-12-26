/**
 * Small helpers for channel authors. Everything here is pure.
 *
 * A channel may import this file and define.ts, and nothing else outside its
 * own folder.
 */

const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'] as const;
const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'] as const;

export interface LocalDate {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** "MONDAY". */
  weekday: (typeof WEEKDAYS)[number];
  /** "JUNE". */
  monthName: (typeof MONTHS)[number];
  /** "2027-01-31", the local calendar day. */
  dateKey: string;
}

/** The wall-clock date and time at `now` in a timezone. */
export function localDate(now: Date, timezone: string): LocalDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour: get('hour') % 24,
    minute: get('minute'),
    weekday: WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] as LocalDate['weekday'],
    monthName: MONTHS[month - 1] as LocalDate['monthName'],
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
  };
}

/** Whole calendar days from one "YYYY-MM-DD" to another. Negative if earlier. */
export function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86_400_000);
}

/** 1 to 366. */
export function dayOfYear(date: LocalDate): number {
  return daysBetween(`${date.year}-01-01`, date.dateKey) + 1;
}

/**
 * The instant a wall-clock time happens in a timezone, in epoch milliseconds.
 * Used to read calendar times written as local time in a named zone.
 */
export function zonedToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  // What the zone's clock reads at the guess tells us its offset there.
  const shown = localDate(new Date(guess), timezone);
  const shownAsUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute);
  return guess - (shownAsUtc - guess);
}

/** "7:05 AM". */
export function clockTime(hour: number, minute: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}
