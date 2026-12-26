import { expect, it } from 'vitest';
import { fitOnBoard, testChannel } from '../testing.js';
import channel from './index.js';
import { QUOTES } from './quotes.js';

it('shows the same quote all day and a different one tomorrow', async () => {
  const morning = await testChannel(channel, { now: '2027-03-01T08:00:00Z' });
  const evening = await testChannel(channel, { now: '2027-03-01T20:00:00Z' });
  const tomorrow = await testChannel(channel, { now: '2027-03-02T08:00:00Z' });
  expect(morning.content?.headline).toBe(evening.content?.headline);
  expect(tomorrow.content?.headline).not.toBe(morning.content?.headline);
  expect(morning.content?.detail).toBeTruthy();
});

it('can leave the author off', async () => {
  const { content } = await testChannel(channel, { settings: { showAuthor: false }, now: '2027-03-01T08:00:00Z' });
  expect(content?.detail).toBeUndefined();
});

it('every quote fits a Flagship without losing words', () => {
  for (const quote of QUOTES) {
    expect(fitOnBoard({ headline: quote.text, detail: quote.by }), quote.text).toMatchObject({ fits: true, lossy: false });
  }
});
