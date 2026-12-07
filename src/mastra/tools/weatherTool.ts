import { setTimeout as delay } from 'node:timers/promises';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

const date = z.iso.date();
const offset = z.number().int().min(-36500).max(36500);
const querySchema = z.object({
  city: z.string().trim().min(1).max(150),
  region: z.string().trim().min(1).max(150).optional(),
  countryCode: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  period: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('current') }),
    z.object({ kind: z.literal('forecast'), startOffsetDays: offset, endOffsetDays: offset }),
    z.object({ kind: z.literal('dates'), startDate: date, endDate: date }),
  ]),
});

const locationSchema = z.object({
  name: z.string(),
  admin1: z.string().optional(),
  country_code: z.string(),
  timezone: z.string(),
  population: z.number().nonnegative().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
const geocodingSchema = z.object({ results: z.array(locationSchema).default([]) });
const measurement = z.number().nullable();
const currentSchema = z.object({
  current: z.object({
    time: z.string(),
    temperature_2m: measurement,
    precipitation: z.number().nonnegative().nullable(),
  }).nullish(),
});
const dailySchema = z.object({
  daily: z.object({
    time: z.array(date),
    temperature_2m_min: z.array(measurement),
    temperature_2m_max: z.array(measurement),
    precipitation_probability_max: z.array(z.number().min(0).max(100).nullable()),
  }).nullish(),
});

export type WeatherQuery = z.infer<typeof querySchema>;

type WeatherDependencies = Readonly<{
  fetch: typeof globalThis.fetch;
  now: () => Date;
}>;

class WeatherSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeatherSourceError';
  }
}

async function fetchData(url: URL, fetcher: WeatherDependencies['fetch'], parentSignal: AbortSignal) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(4000)]);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const response = await fetcher(url, { signal, redirect: 'error' }).catch((error: unknown) => {
      signal.throwIfAborted();
      if (attempt > 0) throw error;
      return undefined;
    });

    if (response?.ok) return await response.json() as unknown;

    const status = response?.status;
    const retryAfter = response?.headers.get('retry-after');
    await response?.body?.cancel();
    if (attempt > 0 || (status !== undefined && status !== 429 && status < 500)) {
      throw new WeatherSourceError('Weather provider request failed');
    }

    const retryAfterMs = retryAfter === null || retryAfter === undefined
      ? 0
      : /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Math.max(0, Date.parse(retryAfter) - Date.now());
    if (retryAfterMs >= 4000) throw new WeatherSourceError('Weather provider retry exceeds its time budget');
    await delay(Math.max(retryAfterMs || 0, Math.random() * 150), undefined, { signal });
  }
}

function fold(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

function describeLocation(location: z.infer<typeof locationSchema>) {
  return {
    name: location.name,
    region: location.admin1,
    countryCode: location.country_code,
    timezone: location.timezone,
  };
}

function dateWithOffset(day: string, offsetDays: number) {
  const shifted = new Date(day + 'T12:00:00Z');
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return shifted.toISOString().slice(0, 10);
}

export function forecastWindow(
  period: Exclude<WeatherQuery['period'], { kind: 'current' }>,
  timezone: string,
  now: Date,
) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const today = ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
  const lastDay = dateWithOffset(today, 15);
  const start = period.kind === 'dates' ? period.startDate : dateWithOffset(today, period.startOffsetDays);
  const end = period.kind === 'dates' ? period.endDate : dateWithOffset(today, period.endOffsetDays);
  if (start > end || end < today || start > lastDay) return undefined;

  return {
    start: start < today ? today : start,
    end: end > lastDay ? lastDay : end,
    partial: start < today || end > lastDay,
  };
}

export async function lookupWeather(query: WeatherQuery, signal: AbortSignal, dependencies: WeatherDependencies) {
  const { fetch: fetcher, now } = dependencies;
  const geocoding = new URL('https://geocoding-api.open-meteo.com/v1/search');
  geocoding.searchParams.set('name', query.region ? query.city + ', ' + query.region : query.city);
  geocoding.searchParams.set('count', '10');
  if (query.countryCode) geocoding.searchParams.set('countryCode', query.countryCode.toUpperCase());

  const { results } = geocodingSchema.parse(await fetchData(geocoding, fetcher, signal));
  const { countryCode } = query;
  const matching = results.filter(location =>
    !countryCode || location.country_code === countryCode.toUpperCase(),
  );
  const exact = matching.filter(location => fold(location.name) === fold(query.city));
  const candidates = exact.length > 0 ? exact : matching;
  if (candidates.length === 0) return { kind: 'notFound' } as const;
  const selected = exact.length > 0
    ? exact.reduce((best, candidate) => (candidate.population ?? 0) > (best.population ?? 0) ? candidate : best)
    : candidates[0];

  const location = { ...describeLocation(selected), assumed: candidates.length > 1 };
  const forecast = new URL('https://api.open-meteo.com/v1/forecast');
  forecast.search = new URLSearchParams({
    latitude: String(selected.latitude),
    longitude: String(selected.longitude),
    timezone: 'auto',
    temperature_unit: 'celsius',
    precipitation_unit: 'mm',
  }).toString();
  const noData = { kind: 'noData', location } as const;

  if (query.period.kind === 'current') {
    forecast.searchParams.set('current', 'temperature_2m,precipitation');
    const { current } = currentSchema.parse(await fetchData(forecast, fetcher, signal));
    if (!current || (current.temperature_2m === null && current.precipitation === null)) return noData;

    return {
      kind: current.temperature_2m === null || current.precipitation === null ? 'partial' : 'available',
      location,
      current: {
        time: current.time,
        temperatureCelsius: current.temperature_2m,
        precipitationMillimeters: current.precipitation,
      },
    } as const;
  }

  const window = forecastWindow(query.period, location.timezone, now());
  if (!window) return noData;
  forecast.searchParams.set('start_date', window.start);
  forecast.searchParams.set('end_date', window.end);
  forecast.searchParams.set('daily', 'temperature_2m_min,temperature_2m_max,precipitation_probability_max');
  const { daily } = dailySchema.parse(await fetchData(forecast, fetcher, signal));
  if (!daily) return noData;

  const { time, temperature_2m_min, temperature_2m_max, precipitation_probability_max } = daily;
  if ([temperature_2m_min, temperature_2m_max, precipitation_probability_max].some(values => values.length !== time.length) ||
      new Set(time).size !== time.length) {
    throw new WeatherSourceError('Weather provider returned inconsistent dates');
  }

  const days = time.flatMap((day, index) => {
    if (day < window.start || day > window.end) return [];
    const minCelsius = temperature_2m_min[index];
    const maxCelsius = temperature_2m_max[index];
    const precipitationProbabilityPercent = precipitation_probability_max[index];
    if (minCelsius === null && maxCelsius === null && precipitationProbabilityPercent === null) return [];
    return [{ date: day, minCelsius, maxCelsius, precipitationProbabilityPercent }];
  });
  if (days.length === 0) return noData;

  const expectedDays = (Date.parse(window.end) - Date.parse(window.start)) / 86400000 + 1;
  const partial = window.partial || days.length !== expectedDays || days.some(day =>
    day.minCelsius === null || day.maxCelsius === null || day.precipitationProbabilityPercent === null,
  );

  return { kind: partial ? 'partial' : 'available', location, days } as const;
}

export const weatherTool = createTool({
  id: 'lookup-weather',
  description: 'Look up current temperature and precipitation or daily temperature range and rain probability. Resolve the city and use local calendar days.',
  inputSchema: querySchema,
  execute: async (query, { abortSignal }) => {
    try {
      return await lookupWeather(query, abortSignal ?? new AbortController().signal, {
        fetch: globalThis.fetch,
        now: () => new Date(),
      });
    } catch {
      return { kind: 'unavailable' } as const;
    }
  },
});
