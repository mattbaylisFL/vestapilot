import { defineChannel } from '../define.js';
import { clockTime, localDate } from '../kit.js';
import { eventsToday } from './ics.js';

export default defineChannel({
  id: 'calendar',
  name: 'Calendar',
  description: 'The next thing on your calendar today, from an iCal (.ics) address.',
  settings: {
    url: {
      type: 'string',
      label: 'Calendar address (.ics)',
      help: 'The secret iCal address from your calendar app. Anyone holding it can read the calendar, so it is never shown again here.',
      required: true,
      secret: true,
      maxLength: 500,
    },
    allDay: { type: 'boolean', label: 'Include all-day events', default: true },
  },
  schedule: { at: ['07:20'] },
  async run({ settings, now, timezone, fetch }) {
    // Calendar apps hand out webcal:// links; they are https underneath.
    const response = await fetch(settings.url.replace(/^webcal:\/\//i, 'https://'), {
      headers: { accept: 'text/calendar' },
    });
    if (!response.ok) throw new Error(`The calendar answered ${response.status}.`);

    const events = eventsToday(await response.text(), now, timezone).filter(
      (event) => (event.startsAt === null ? settings.allDay : event.startsAt >= now.getTime()),
    );
    // Timed events first: "what is next" beats "what is on all day".
    const next = events.find((event) => event.startsAt !== null) ?? events[0];
    if (!next) return null;

    const at = next.startsAt === null ? null : localDate(new Date(next.startsAt), timezone);
    const more = events.length - 1;
    return {
      headline: next.summary,
      detail: [at ? clockTime(at.hour, at.minute) : 'TODAY', more > 0 ? `+${more} MORE` : ''].filter(Boolean).join(' '),
    };
  },
});
