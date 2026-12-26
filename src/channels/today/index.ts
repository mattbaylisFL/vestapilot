import { defineChannel } from '../define.js';
import { localDate } from '../kit.js';

export default defineChannel({
  id: 'today',
  name: 'Today',
  description: 'The day and date, once each morning.',
  settings: {
    greeting: {
      type: 'string',
      label: 'Line under the date (optional)',
      placeholder: 'HAVE A GOOD ONE',
      maxLength: 44,
    },
  },
  schedule: { at: ['07:05'] },
  run({ now, timezone, settings }) {
    const date = localDate(now, timezone);
    return {
      headline: date.weekday,
      detail: [`${date.monthName} ${date.day}`, settings.greeting].filter(Boolean).join(' - '),
    };
  },
});
