import { defineChannel } from '../define.js';
import { dayOfYear, localDate } from '../kit.js';
import { QUOTES } from './quotes.js';

export default defineChannel({
  id: 'quote',
  name: 'Quote of the day',
  description: 'A short line from the public domain, a different one each day.',
  settings: {
    showAuthor: { type: 'boolean', label: 'Show who said it', default: true },
  },
  schedule: { at: ['08:00'] },
  run({ now, timezone, settings }) {
    const date = localDate(now, timezone);
    // The same quote all day, and a year-long walk through the list.
    const quote = QUOTES[(date.year * 366 + dayOfYear(date)) % QUOTES.length];
    if (!quote) return null;
    return { headline: quote.text, detail: settings.showAuthor ? quote.by : undefined };
  },
});
