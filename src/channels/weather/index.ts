import { defineChannel } from '../define.js';

/** WMO weather codes, as Open-Meteo reports them, in words that fit a board. */
const CONDITIONS: Array<[max: number, words: string]> = [
  [0, 'CLEAR'],
  [2, 'PARTLY CLOUDY'],
  [3, 'CLOUDY'],
  [48, 'FOG'],
  [57, 'DRIZZLE'],
  [67, 'RAIN'],
  [77, 'SNOW'],
  [82, 'SHOWERS'],
  [86, 'SNOW SHOWERS'],
  [99, 'THUNDERSTORM'],
];

interface Forecast {
  daily?: {
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: Array<number | null>;
  };
}

export default defineChannel({
  id: 'weather',
  name: 'Weather',
  description: "Today's forecast from Open-Meteo. No account or key needed.",
  settings: {
    latitude: { type: 'number', label: 'Latitude', help: 'For example 40.71', required: true, min: -90, max: 90 },
    longitude: { type: 'number', label: 'Longitude', help: 'For example -74.01', required: true, min: -180, max: 180 },
    units: { type: 'select', label: 'Units', options: ['fahrenheit', 'celsius'], default: 'fahrenheit' },
  },
  schedule: { at: ['07:15'] },
  async run({ settings, timezone, fetch }) {
    const query = new URLSearchParams({
      latitude: String(settings.latitude),
      longitude: String(settings.longitude),
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      temperature_unit: settings.units,
      timezone,
      forecast_days: '1',
    });
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`);
    if (!response.ok) throw new Error(`Open-Meteo answered ${response.status}.`);

    const daily = (await response.json<Forecast>()).daily;
    const code = daily?.weather_code?.[0];
    const high = daily?.temperature_2m_max?.[0];
    const low = daily?.temperature_2m_min?.[0];
    if (code === undefined || high === undefined || low === undefined) {
      throw new Error('Open-Meteo sent a forecast with no data for today.');
    }

    const words = CONDITIONS.find(([max]) => code <= max)?.[1] ?? 'WEATHER';
    const unit = settings.units === 'celsius' ? 'C' : 'F';
    const rain = daily?.precipitation_probability_max?.[0];
    return {
      headline: words,
      metrics: [
        { label: 'HIGH', value: `${Math.round(high)}${unit}` },
        { label: 'LOW', value: `${Math.round(low)}${unit}` },
        ...(typeof rain === 'number' ? [{ label: 'RAIN', value: `${Math.round(rain)}%` }] : []),
      ],
    };
  },
});
