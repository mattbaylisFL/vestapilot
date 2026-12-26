/**
 * A small iCalendar reader: enough to answer "what is on today".
 *
 * Understands single events and the common repeating ones (daily, weekly with
 * chosen weekdays, monthly on the same day number, yearly), with an interval
 * and an end date. It does not understand "the second Tuesday" style rules,
 * repeat counts on those, or individually moved or deleted instances; an
 * event using one of those may be missing or shown on a day it was canceled.
 */

import { daysBetween, localDate, zonedToEpoch } from '../kit.js';

export interface CalendarEvent {
  summary: string;
  /** Epoch milliseconds of today's start, or null for an all-day event. */
  startsAt: number | null;
}

interface RawEvent {
  summary: string;
  canceled: boolean;
  start: { year: number; month: number; day: number; hour: number; minute: number; allDay: boolean; zone: string | 'utc' | null };
  rule: Record<string, string> | null;
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Events that happen on the local day containing `now`, earliest first. */
export function eventsToday(ics: string, now: Date, timezone: string): CalendarEvent[] {
  const today = localDate(now, timezone);
  const events: CalendarEvent[] = [];

  for (const raw of parse(ics)) {
    if (raw.canceled || raw.summary === '') continue;
    const zone = raw.start.zone === null ? timezone : raw.start.zone === 'utc' ? 'UTC' : raw.start.zone;

    // The calendar day the event first started on, as the owner sees it.
    let firstKey: string;
    let hour = raw.start.hour;
    let minute = raw.start.minute;
    if (raw.start.allDay) {
      firstKey = key(raw.start.year, raw.start.month, raw.start.day);
    } else {
      const first = safeEpoch(raw.start, zone);
      if (first === null) continue;
      const local = localDate(new Date(first), timezone);
      firstKey = local.dateKey;
      hour = local.hour;
      minute = local.minute;
    }

    if (!occursOn(firstKey, today.dateKey, raw.rule)) continue;
    events.push({
      summary: raw.summary,
      startsAt: raw.start.allDay ? null : zonedToEpoch(today.year, today.month, today.day, hour, minute, timezone),
    });
  }

  return events.sort((a, b) => (a.startsAt ?? 0) - (b.startsAt ?? 0));
}

function safeEpoch(start: RawEvent['start'], zone: string): number | null {
  try {
    return zonedToEpoch(start.year, start.month, start.day, start.hour, start.minute, zone);
  } catch {
    return null; // a timezone name this runtime does not know
  }
}

function key(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function weekday(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay();
}

function occursOn(firstKey: string, todayKey: string, rule: Record<string, string> | null): boolean {
  const days = daysBetween(firstKey, todayKey);
  if (days < 0) return false;
  if (rule === null) return days === 0;

  const until = rule.UNTIL;
  if (until && /^\d{8}/.test(until)) {
    const untilKey = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`;
    if (daysBetween(untilKey, todayKey) > 0) return false;
  }

  const interval = Math.max(1, Number(rule.INTERVAL ?? '1') || 1);
  const count = rule.COUNT ? Number(rule.COUNT) : null;
  const [fy, fm, fd] = firstKey.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = todayKey.split('-').map(Number) as [number, number, number];

  switch (rule.FREQ) {
    case 'DAILY':
      return days % interval === 0 && (count === null || days / interval < count);

    case 'WEEKLY': {
      const weeks = Math.floor((days + weekday(firstKey)) / 7);
      if (weeks % interval !== 0) return false;
      const byDay = rule.BYDAY?.split(',').map((d) => d.trim().slice(-2));
      if (byDay && byDay.length > 0) return byDay.includes(DAY_CODES[weekday(todayKey)] as string);
      return weekday(todayKey) === weekday(firstKey) && (count === null || weeks / interval < count);
    }

    case 'MONTHLY': {
      if (rule.BYDAY || rule.BYSETPOS) return false; // "second Tuesday" rules are not understood
      const months = (ty - fy) * 12 + (tm - fm);
      return td === fd && months % interval === 0;
    }

    case 'YEARLY':
      return tm === fm && td === fd && (ty - fy) % interval === 0;

    default:
      return false;
  }
}

function parse(ics: string): RawEvent[] {
  // Long lines are folded: a line starting with a space continues the last.
  const lines = ics.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events: RawEvent[] = [];
  let current: Partial<RawEvent> | null = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = { summary: '', canceled: false, rule: null };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current?.start) events.push(current as RawEvent);
      current = null;
      continue;
    }
    if (!current) continue;

    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const [name, ...params] = line.slice(0, colon).split(';');
    const value = line.slice(colon + 1);

    switch (name?.toUpperCase()) {
      case 'SUMMARY':
        current.summary = value
          .replace(/\\n/gi, ' ')
          .replace(/\\([,;\\])/g, '$1')
          .trim();
        break;
      case 'STATUS':
        current.canceled = value.trim().toUpperCase() === 'CANCELLED';
        break;
      case 'RRULE':
        current.rule = Object.fromEntries(
          value.split(';').map((part) => {
            const [k, v] = part.split('=');
            return [(k ?? '').toUpperCase(), (v ?? '').toUpperCase()];
          }),
        );
        break;
      case 'DTSTART': {
        const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?$/.exec(value.trim());
        if (!match) break;
        const tzid = params.find((p) => p.toUpperCase().startsWith('TZID='))?.slice(5) ?? null;
        current.start = {
          year: Number(match[1]),
          month: Number(match[2]),
          day: Number(match[3]),
          hour: Number(match[4] ?? '0'),
          minute: Number(match[5] ?? '0'),
          allDay: match[4] === undefined,
          zone: match[6] === 'Z' ? 'utc' : tzid,
        };
        break;
      }
    }
  }
  return events;
}
