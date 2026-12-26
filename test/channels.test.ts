import { describe, expect, it } from 'vitest';
import { defineChannel } from '../src/channels/define.js';
import { ChannelFetchError, MAX_REQUESTS_PER_RUN, MAX_RESPONSE_BYTES, sandboxedFetch, urlProblem } from '../src/channels/fetch.js';
import { CHANNELS } from '../src/channels/registry.js';
import { readSettings, runChannel } from '../src/channels/runner.js';
import { everyMinutes, nextRun, scheduleProblem } from '../src/channels/schedule.js';

const OPTIONS = { now: Date.UTC(2027, 2, 1, 12, 0), timezone: 'UTC', board: { rows: 6, cols: 22 } };

describe('schedule', () => {
  it('parses intervals and refuses ones that are too frequent', () => {
    expect(everyMinutes('30m')).toBe(30);
    expect(everyMinutes('2h')).toBe(120);
    expect(everyMinutes('5m')).toBeNull();
    expect(everyMinutes('soon')).toBeNull();
    expect(scheduleProblem({ every: '1m' })).toContain('15m');
    expect(scheduleProblem({ at: ['7:00'] })).toContain('07:00');
    expect(scheduleProblem({ at: [] })).toBeTruthy();
    expect(scheduleProblem({ at: ['07:00', '17:30'] })).toBeNull();
  });

  it('aligns intervals to the clock', () => {
    expect(nextRun({ every: '30m' }, Date.UTC(2027, 2, 1, 12, 10), 'UTC')).toBe(Date.UTC(2027, 2, 1, 12, 30));
    expect(nextRun({ every: '30m' }, Date.UTC(2027, 2, 1, 12, 30), 'UTC')).toBe(Date.UTC(2027, 2, 1, 13, 0));
  });

  it('finds the next time of day in the owner timezone', () => {
    // 12:00 UTC is 07:00 in New York (EST).
    const at = { at: ['07:05', '17:30'] };
    expect(nextRun(at, Date.UTC(2027, 2, 1, 12, 0), 'America/New_York')).toBe(Date.UTC(2027, 2, 1, 12, 5));
    expect(nextRun(at, Date.UTC(2027, 2, 1, 12, 5), 'America/New_York')).toBe(Date.UTC(2027, 2, 1, 22, 30));
    expect(nextRun(at, Date.UTC(2027, 2, 1, 23, 0), 'America/New_York')).toBe(Date.UTC(2027, 2, 2, 12, 5));
  });
});

describe('sandboxed fetch', () => {
  it('allows only public https hostnames', () => {
    expect(urlProblem('https://api.example.org/v1')).toBeNull();
    for (const bad of [
      'http://api.example.org/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://localhost/',
      'https://router.local/',
      'https://intranet/',
      'https://user:pw@api.example.org/',
      'https://api.example.org:8443/',
      'file:///etc/passwd',
      'not a url',
    ]) {
      expect(urlProblem(bad), bad).not.toBeNull();
    }
  });

  it('checks every redirect hop like the first', async () => {
    const fetch = sandboxedFetch(async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest' } }));
    await expect(fetch('https://api.example.org/')).rejects.toThrow(ChannelFetchError);
  });

  it('follows a redirect to another public host', async () => {
    const seen: string[] = [];
    const fetch = sandboxedFetch(async (input) => {
      seen.push(input);
      return input.includes('old')
        ? new Response(null, { status: 301, headers: { location: 'https://new.example.org/data' } })
        : new Response('{"ok":true}');
    });
    expect(await (await fetch('https://old.example.org/data')).json()).toEqual({ ok: true });
    expect(seen).toEqual(['https://old.example.org/data', 'https://new.example.org/data']);
  });

  it('caps the number of requests in one run', async () => {
    const fetch = sandboxedFetch(async () => new Response('ok'));
    for (let i = 0; i < MAX_REQUESTS_PER_RUN; i += 1) await fetch('https://api.example.org/');
    await expect(fetch('https://api.example.org/')).rejects.toThrow('requests per run');
  });

  it('caps the size of a response', async () => {
    const fetch = sandboxedFetch(async () => new Response('x'.repeat(MAX_RESPONSE_BYTES + 1)));
    await expect(fetch('https://api.example.org/')).rejects.toThrow('larger than');
  });

  it('sends GET with only harmless headers', async () => {
    let init: RequestInit | undefined;
    const fetch = sandboxedFetch(async (_, i) => {
      init = i;
      return new Response('ok');
    });
    await fetch('https://api.example.org/', { headers: { Accept: 'text/plain', Cookie: 'a=b', Host: 'evil' } });
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({ Accept: 'text/plain' });
  });
});

describe('settings', () => {
  const schema = defineChannel({
    id: 't',
    name: 'T',
    description: '',
    settings: {
      name: { type: 'string', label: 'Name', required: true, maxLength: 5 },
      count: { type: 'number', label: 'Count', min: 1, max: 9, default: 3 },
      when: { type: 'date', label: 'When' },
      on: { type: 'boolean', label: 'On', default: true },
      unit: { type: 'select', label: 'Unit', options: ['a', 'b'], default: 'a' },
      key: { type: 'string', label: 'Key', secret: true },
    },
    schedule: { at: ['07:00'] },
    run: () => null,
  }).settings;

  it('coerces form strings and applies defaults', () => {
    expect(readSettings(schema, { name: ' Al ', count: '4', on: 'off', when: '2027-01-31' })).toEqual({
      ok: true,
      settings: { name: 'Al', count: 4, when: '2027-01-31', on: false, unit: 'a' },
    });
    expect(readSettings(schema, { name: 'Al' })).toMatchObject({ settings: { count: 3, on: true } });
  });

  it('explains what is wrong', () => {
    expect(readSettings(schema, {})).toEqual({ ok: false, message: 'Name is required.' });
    expect(readSettings(schema, { name: 'toolong' })).toMatchObject({ ok: false });
    expect(readSettings(schema, { name: 'Al', count: '12' })).toEqual({ ok: false, message: 'Count: must be at most 9.' });
    expect(readSettings(schema, { name: 'Al', when: 'tomorrow' })).toMatchObject({ ok: false });
    expect(readSettings(schema, { name: 'Al', unit: 'c' })).toMatchObject({ ok: false });
  });

  it('keeps a saved secret when the box is left blank', () => {
    expect(readSettings(schema, { name: 'Al', key: '' }, { key: 'saved' })).toMatchObject({ settings: { key: 'saved' } });
    expect(readSettings(schema, { name: 'Al', key: 'new' }, { key: 'saved' })).toMatchObject({ settings: { key: 'new' } });
  });
});

describe('runner', () => {
  const make = (run: () => unknown) =>
    defineChannel({ id: 'x', name: 'X', description: '', settings: {}, schedule: { at: ['07:00'] }, run: run as never });

  it('caps urgency: a channel can never be urgent or forced', async () => {
    const result = await runChannel(make(() => ({ headline: 'HI', urgency: 'urgent', forced: true })), {}, OPTIONS);
    expect(result).toMatchObject({ kind: 'content', request: { urgency: 'ambient', forced: false, source: 'channel' } });
  });

  it('namespaces the dedupe key so channels cannot collide with each other or an assistant', async () => {
    const result = await runChannel(make(() => ({ headline: 'HI', dedupeKey: 'weather' })), {}, OPTIONS);
    expect(result).toMatchObject({ request: { dedupeKey: 'channel:x:weather' } });
  });

  it('treats null as nothing to post and a throw as an error', async () => {
    expect(await runChannel(make(() => null), {}, OPTIONS)).toEqual({ kind: 'nothing' });
    expect(await runChannel(make(() => { throw new Error('boom'); }), {}, OPTIONS)).toEqual({ kind: 'error', message: 'boom' });
    expect(await runChannel(make(() => ({ headline: '  ' })), {}, OPTIONS)).toMatchObject({ kind: 'error' });
  });
});

describe('registry', () => {
  it('lists every first-party channel with a valid schedule and a unique id', () => {
    expect(CHANNELS.map((c) => c.id).sort()).toEqual(['calendar', 'countdown', 'quote', 'today', 'weather']);
    for (const channel of CHANNELS) expect(scheduleProblem(channel.schedule), channel.id).toBeNull();
  });
});
