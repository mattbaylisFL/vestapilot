import { expect, it } from 'vitest';
import { testChannel } from '../testing.js';
import channel from './index.js';
import { eventsToday } from './ics.js';

const URL = 'https://calendar.example.org/private/abc123/basic.ics';
const settings = { url: URL };

function ics(...events: string[]): string {
  return ['BEGIN:VCALENDAR', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e.trim().split('\n').map((l) => l.trim()), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
}

// Monday 1 March 2027, 07:20 in New York.
const now = '2027-03-01T12:20:00Z';
const timezone = 'America/New_York';

it('shows the next timed event today, in local time', async () => {
  const body = ics(
    `SUMMARY:Dentist
     DTSTART;TZID=America/New_York:20270301T143000`,
    `SUMMARY:Standup
     DTSTART:20270301T140000Z`,
    `SUMMARY:Tomorrow thing
     DTSTART:20270302T140000Z`,
  );
  const { content } = await testChannel(channel, { settings, now, timezone, responses: { [URL]: body } });
  expect(content).toMatchObject({ headline: 'Standup', detail: '9:00 AM +1 MORE' });
});

it('skips events that already started and canceled ones', async () => {
  const body = ics(
    `SUMMARY:Early run
     DTSTART:20270301T110000Z`,
    `SUMMARY:Called off
     STATUS:CANCELLED
     DTSTART:20270301T180000Z`,
  );
  const { content, error } = await testChannel(channel, { settings, now, timezone, responses: { [URL]: body } });
  expect(content).toBeNull();
  expect(error).toBeNull();
});

it('falls back to an all-day event, unless they are switched off', async () => {
  const body = ics(`SUMMARY:Recycling day\nDTSTART;VALUE=DATE:20270301`);
  const on = await testChannel(channel, { settings, now, timezone, responses: { [URL]: body } });
  expect(on.content).toMatchObject({ headline: 'Recycling day', detail: 'TODAY' });
  const off = await testChannel(channel, { settings: { ...settings, allDay: false }, now, timezone, responses: { [URL]: body } });
  expect(off.content).toBeNull();
});

it('accepts a webcal address', async () => {
  const { requested } = await testChannel(channel, {
    settings: { url: URL.replace('https://', 'webcal://') },
    now,
    timezone,
    responses: { [URL]: ics() },
  });
  expect(requested).toEqual([URL]);
});

it('never puts the secret address in an error', async () => {
  const { error } = await testChannel(channel, { settings: { url: 'http://calendar.example.org/secret-token' }, now, timezone });
  expect(error).toContain('only https');
  expect(error).not.toContain('secret-token');
});

it('understands the common repeating rules', () => {
  const at = new Date(now);
  const names = (body: string) => eventsToday(body, at, timezone).map((e) => e.summary);

  expect(names(ics(`SUMMARY:Daily\nDTSTART:20270101T150000Z\nRRULE:FREQ=DAILY`))).toEqual(['Daily']);
  expect(names(ics(`SUMMARY:Every other day, off\nDTSTART:20270228T150000Z\nRRULE:FREQ=DAILY;INTERVAL=2`))).toEqual([]);
  expect(names(ics(`SUMMARY:Ended\nDTSTART:20270101T150000Z\nRRULE:FREQ=DAILY;UNTIL=20270215T000000Z`))).toEqual([]);
  expect(names(ics(`SUMMARY:Mon Wed\nDTSTART:20270104T150000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE`))).toEqual(['Mon Wed']);
  expect(names(ics(`SUMMARY:Tuesdays\nDTSTART:20270105T150000Z\nRRULE:FREQ=WEEKLY`))).toEqual([]);
  expect(names(ics(`SUMMARY:Every two weeks, off week\nDTSTART:20270222T150000Z\nRRULE:FREQ=WEEKLY;INTERVAL=2`))).toEqual([]);
  expect(names(ics(`SUMMARY:Every two weeks, on week\nDTSTART:20270215T150000Z\nRRULE:FREQ=WEEKLY;INTERVAL=2`))).toEqual(['Every two weeks, on week']);
  expect(names(ics(`SUMMARY:First of month\nDTSTART:20260601T150000Z\nRRULE:FREQ=MONTHLY`))).toEqual(['First of month']);
  expect(names(ics(`SUMMARY:Birthday\nDTSTART;VALUE=DATE:19900301\nRRULE:FREQ=YEARLY`))).toEqual(['Birthday']);
  expect(names(ics(`SUMMARY:Second Tuesday\nDTSTART:20260601T150000Z\nRRULE:FREQ=MONTHLY;BYDAY=2TU`))).toEqual([]);
});

it('unfolds long lines and unescapes commas', () => {
  const body = 'BEGIN:VEVENT\r\nSUMMARY:Lunch\\, with a very long\r\n  name\r\nDTSTART:20270301T170000Z\r\nEND:VEVENT';
  expect(eventsToday(body, new Date(now), timezone)[0]?.summary).toBe('Lunch, with a very long name');
});
