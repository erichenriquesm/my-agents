import { afterEach, expect, test } from 'bun:test';
import { forecastWindow, lookupWeather, type WeatherQuery } from '../../../src/mastra/tools/weatherTool';

const recife = {
  name: 'Recife', admin1: 'Pernambuco', country_code: 'BR', timezone: 'America/Recife',
  latitude: -8.05, longitude: -34.9,
};
const query: WeatherQuery = {
  city: 'Recife', countryCode: 'BR', period: { kind: 'forecast', startOffsetDays: 1, endOffsetDays: 1 },
};
const now = () => new Date('2026-12-08T01:30:00Z');
const signal = new AbortController().signal;
let server: ReturnType<typeof Bun.serve> | undefined;

function fakeProvider(handler: (url: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const fake = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch: request => {
      const url = new URL(request.url);
      urls.push(url);
      return handler(url);
    },
  });
  server = fake;
  const fetcher: typeof fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const source = new URL(String(input));
      return fetch(new URL(source.pathname + source.search, fake.url), init);
    },
    { preconnect: fetch.preconnect },
  );
  return { urls, fetch: fetcher, now };
}

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

test('TU-04 — computes tomorrow in the destination timezone and clips range', () => {
  expect(forecastWindow({ kind: 'forecast', startOffsetDays: 1, endOffsetDays: 30 }, recife.timezone, now()))
    .toEqual({ start: '2026-12-08', end: '2026-12-22', partial: true });
  expect(forecastWindow({ kind: 'dates', startDate: '2026-11-01', endDate: '2026-11-02' }, recife.timezone, now()))
    .toBeUndefined();
});

test('TU-03 and TI-02 — maps partial forecast and preserves zero', async () => {
  const provider = fakeProvider(url => url.pathname.endsWith('search')
    ? Response.json({ results: [recife] })
    : Response.json({ daily: {
      time: ['2026-12-08'], temperature_2m_min: [null], temperature_2m_max: [30], precipitation_probability_max: [0],
    } }));
  expect(await lookupWeather(query, signal, provider)).toMatchObject({
    kind: 'partial', days: [{ date: '2026-12-08', minCelsius: null, maxCelsius: 30, precipitationProbabilityPercent: 0 }],
  });
  expect(provider.urls[0].searchParams.get('countryCode')).toBe('BR');
  expect(provider.urls[1].searchParams.get('start_date')).toBe('2026-12-08');
  expect(provider.urls[1].searchParams.get('temperature_unit')).toBe('celsius');
});

test('TI-02 — consults the most populous exact match even when it is listed second', async () => {
  const provider = fakeProvider(url => url.pathname.endsWith('search')
    ? Response.json({ results: [
      { ...recife, name: 'São Paulo', admin1: 'São Paulo', latitude: -23.8, population: 1500 },
      { ...recife, name: 'São Paulo', admin1: 'São Paulo', latitude: -23.55, population: 11000000 },
    ] })
    : Response.json({ current: { time: '2026-12-07T22:30', temperature_2m: 24, precipitation: 0 } }));
  const result = await lookupWeather({
    city: 'São Paulo', region: 'São Paulo', countryCode: 'BR', period: { kind: 'current' },
  }, signal, provider);
  expect(result).toMatchObject({
    kind: 'available',
    location: { name: 'São Paulo', region: 'São Paulo', assumed: true },
    current: { temperatureCelsius: 24 },
  });
  expect(provider.urls[1].searchParams.get('latitude')).toBe('-23.55');
});

test('TI-02 — retries 429, then treats an empty forecast as absence of data', async () => {
  let searches = 0;
  const provider = fakeProvider(url => {
    if (url.pathname.endsWith('forecast')) return Response.json({});
    if (searches++ === 0) return new Response(null, { status: 429, headers: { 'retry-after': '0' } });
    return Response.json({ results: [recife] });
  });
  expect(await lookupWeather(query, signal, provider)).toMatchObject({ kind: 'noData' });
  expect(searches).toBe(2);
});

test('TI-02 — fails immediately on permanent provider error', async () => {
  const provider = fakeProvider(() => new Response(null, { status: 403 }));
  await expect(lookupWeather(query, signal, provider)).rejects.toThrow('Weather provider request failed');
  expect(provider.urls).toHaveLength(1);
});

test('TI-02 — fails on a forecast with misaligned dates and values', async () => {
  const provider = fakeProvider(url => url.pathname.endsWith('search')
    ? Response.json({ results: [recife] })
    : Response.json({ daily: {
      time: ['2026-12-08'], temperature_2m_min: [], temperature_2m_max: [30], precipitation_probability_max: [0],
    } }));
  await expect(lookupWeather(query, signal, provider)).rejects.toThrow('inconsistent dates');
});

test('TI-02 — propagates cancellation to the upstream request', async () => {
  const entered = Promise.withResolvers<void>();
  const controller = new AbortController();
  const fetcher: typeof fetch = Object.assign(
    (_input: Parameters<typeof fetch>[0], init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const upstream = init?.signal;
      if (!upstream) {
        reject(new Error('Missing upstream signal'));
        return;
      }
      upstream.addEventListener('abort', () => reject(upstream.reason), { once: true });
      entered.resolve();
    }),
    { preconnect: fetch.preconnect },
  );
  const lookup = lookupWeather(query, controller.signal, { fetch: fetcher, now });
  await entered.promise;
  controller.abort();
  await expect(lookup).rejects.toThrow();
});
