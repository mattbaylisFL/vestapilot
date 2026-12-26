import { expect, it } from 'vitest';
import { testChannel } from '../testing.js';
import channel from './index.js';

const forecast = JSON.stringify({
  daily: {
    weather_code: [61],
    temperature_2m_max: [71.6],
    temperature_2m_min: [58.2],
    precipitation_probability_max: [80],
  },
});
const settings = { latitude: 40.71, longitude: -74.01 };
const now = '2027-03-01T12:15:00Z';

it('turns a forecast into a headline and three metrics', async () => {
  const { content, requested } = await testChannel(channel, {
    settings,
    now,
    timezone: 'America/New_York',
    responses: { 'https://api.open-meteo.com/v1/forecast': forecast },
  });
  expect(content).toMatchObject({
    headline: 'RAIN',
    metrics: [
      { label: 'HIGH', value: '72F' },
      { label: 'LOW', value: '58F' },
      { label: 'RAIN', value: '80%' },
    ],
  });
  expect(requested).toHaveLength(1);
  expect(requested[0]).toContain('latitude=40.71');
  expect(requested[0]).toContain('temperature_unit=fahrenheit');
  expect(requested[0]).toContain('timezone=America%2FNew_York');
});

it('uses celsius when asked', async () => {
  const { content, requested } = await testChannel(channel, {
    settings: { ...settings, units: 'celsius' },
    now,
    responses: { 'https://api.open-meteo.com/': forecast },
  });
  expect(requested[0]).toContain('temperature_unit=celsius');
  expect(content?.metrics?.[0]?.value).toBe('72C');
});

it('fails with a clear message when the service is down', async () => {
  const { content, error } = await testChannel(channel, {
    settings,
    now,
    responses: { 'https://api.open-meteo.com/': { status: 503, body: '' } },
  });
  expect(content).toBeNull();
  expect(error).toBe('Open-Meteo answered 503.');
});

it('refuses a latitude that is not on the planet', async () => {
  expect((await testChannel(channel, { settings: { latitude: 120, longitude: 0 }, now })).error).toBe('Latitude: must be at most 90.');
});
