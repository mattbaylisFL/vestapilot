import { defineChannel } from '../define.js';
import { daysBetween, localDate } from '../kit.js';

export default defineChannel({
  id: 'countdown',
  name: 'Countdown',
  description: 'Days until a date you choose.',
  settings: {
    label: {
      type: 'string',
      label: 'What are we counting down to',
      placeholder: 'LISBON',
      required: true,
      maxLength: 40,
    },
    date: { type: 'date', label: 'Date', required: true },
  },
  schedule: { at: ['07:10'] },
  run({ now, timezone, settings }) {
    const days = daysBetween(localDate(now, timezone).dateKey, settings.date);
    if (days < 0) return null; // the day has passed: nothing worth posting
    if (days === 0) return { headline: 'TODAY', detail: settings.label, status: 'ok' };
    return { headline: `${days} ${days === 1 ? 'DAY' : 'DAYS'}`, detail: `UNTIL ${settings.label}` };
  },
});
