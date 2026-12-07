import { createScorer, extractTrajectory, notScorable } from '@mastra/core/evals';
import { z } from 'zod';
import { weatherTool } from '../tools/weatherTool';

const answerSchema = z.object({ kind: z.string(), response: z.string() });
const value = z.number().nullish();
const weatherDataSchema = z.object({
  kind: z.enum(['available', 'partial']),
  location: z.object({ name: z.string() }),
  current: z.object({
    temperatureCelsius: value,
    precipitationMillimeters: value,
  }).optional(),
  days: z.array(z.object({
    minCelsius: value,
    maxCelsius: value,
    precipitationProbabilityPercent: value,
  })).default([]),
});

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function containsLocation(text: string, location: string) {
  const words = (value: string) => normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return ` ${words(text)} `.includes(` ${words(location)} `);
}

function parseAnswer(text: string) {
  try {
    return answerSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export const weatherAccuracy = createScorer({
  id: 'weather-accuracy',
  name: 'Weather response accuracy',
  description: 'Checks the reported location and numeric weather measurements against this turn’s weather tool results.',
  type: 'agent',
})
  .preprocess(({ run }) => {
    const text = run.output.filter(message => message.role === 'assistant')
      .flatMap(message => message.content.parts)
      .flatMap(part => part.type === 'text' && part.text.trim() ? [part.text] : [])
      .at(-1)?.trim() ?? '';
    const answer = parseAnswer(text);
    if (answer?.kind === 'knowledge') return notScorable('Repository knowledge answer, not a weather forecast.');
    const response = answer?.response ?? text;
    const calls = extractTrajectory(run.output).steps.filter(step =>
      step.stepType === 'tool_call' && ['lookupWeather', weatherTool.id].includes(step.name),
    );
    const observations = calls.flatMap(step => {
      if (step.stepType !== 'tool_call' || !step.success) return [];
      const result = weatherDataSchema.safeParse(step.toolResult);
      return result.success ? [result.data] : [];
    });
    const claims = Array.from(response.matchAll(/(?:([-−]?\d+(?:[.,]\d+)?)\s*(?:a|e|to|and|[-–—])\s*)?([-−]?\d+(?:[.,]\d+)?)\s*(°\s*[cf]|%|mm\b)/giu))
      .flatMap(([, rangeStart, number, unit]) => (rangeStart ? [rangeStart, number] : [number])
        .map(raw => ({ raw, unit })));
    if (observations.length === 0 && claims.length === 0 && answer?.kind !== 'weather') {
      return notScorable('No quantitative weather answer to validate.');
    }

    const matching = observations.filter(observation => containsLocation(response, observation.location.name));
    const celsius = matching.flatMap(({ current, days }) => [
      current?.temperatureCelsius, ...days.flatMap(day => [day.minCelsius, day.maxCelsius]),
    ]).filter((number): number is number => typeof number === 'number');
    const rainfall = matching.flatMap(({ current }) => current?.precipitationMillimeters)
      .filter((number): number is number => typeof number === 'number');
    const probabilities = matching.flatMap(({ days }) => days.map(day => day.precipitationProbabilityPercent))
      .filter((number): number is number => typeof number === 'number');

    const supported = claims.filter(({ raw, unit: rawUnit }) => {
      const number = Number(raw.replace(',', '.').replace('−', '-'));
      const unit = rawUnit.replace(/\s/gu, '').toLowerCase();
      const source = unit === 'mm' ? rainfall : unit === '%' ? probabilities : celsius;
      return source.some(value => {
        const expected = unit === '°f' ? value * 9 / 5 + 32 : value;
        return number === expected || number === Math.round(expected * 10) / 10 || number === Math.round(expected);
      });
    }).length;

    return { hasLocation: matching.length > 0, claims: claims.length, supported, hasToolData: observations.length > 0 };
  })
  .generateScore(({ results }) => {
    const { hasLocation, claims, supported } = results.preprocessStepResult;
    return hasLocation && claims > 0 ? supported / claims : 0;
  })
  .generateReason(({ results }) => {
    const { hasLocation, claims, supported, hasToolData } = results.preprocessStepResult;
    if (!hasToolData) return 'No usable weather tool result supported the answer.';
    if (!hasLocation) return 'The answer omitted the location resolved by the weather tool.';
    if (!claims) return 'The answer omitted numerical weather measurements with units.';
    return `${supported} of ${claims} weather measurements matched the tool results.`;
  });
