import { expect, it } from 'vitest';
import { testChannel } from '../testing.js';
import channel from './index.js';

it('shows the weekday and the date in the owner timezone', async () => {
  // 03:00 UTC on the 2nd is still the evening of the 1st in New York.
  const { content } = await testChannel(channel, { now: '2027-03-02T03:00:00Z', timezone: 'America/New_York' });
  expect(content).toMatchObject({ headline: 'MONDAY', detail: 'MARCH 1', urgency: 'ambient', source: 'channel' });
});

it('adds the greeting when one is set', async () => {
  const { content } = await testChannel(channel, { settings: { greeting: 'HAVE A GOOD ONE' }, now: '2027-03-01T12:00:00Z' });
  expect(content?.detail).toBe('MARCH 1 - HAVE A GOOD ONE');
});
