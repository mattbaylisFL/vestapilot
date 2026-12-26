import { expect, it } from 'vitest';
import { testChannel } from '../testing.js';
import channel from './index.js';

const settings = { label: 'LISBON', date: '2027-03-10' };

it('counts whole days in the owner timezone', async () => {
  const { content } = await testChannel(channel, { settings, now: '2027-03-01T12:00:00Z' });
  expect(content).toMatchObject({ headline: '9 DAYS', detail: 'UNTIL LISBON' });
});

it('says DAY for one and TODAY for none', async () => {
  expect((await testChannel(channel, { settings, now: '2027-03-09T12:00:00Z' })).content?.headline).toBe('1 DAY');
  expect((await testChannel(channel, { settings, now: '2027-03-10T12:00:00Z' })).content).toMatchObject({ headline: 'TODAY', status: 'ok' });
});

it('posts nothing once the date has passed', async () => {
  const { content, error } = await testChannel(channel, { settings, now: '2027-03-11T12:00:00Z' });
  expect(content).toBeNull();
  expect(error).toBeNull();
});

it('reports a missing required setting', async () => {
  expect((await testChannel(channel, { settings: { label: 'LISBON' }, now: '2027-03-01T12:00:00Z' })).error).toBe('Date is required.');
});
