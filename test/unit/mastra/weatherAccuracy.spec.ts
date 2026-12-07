import { expect, test } from 'bun:test';
import type { ScorerRunOutputForAgent } from '@mastra/core/evals';
import { weatherAccuracy } from '../../../src/mastra/scorers/weatherAccuracy';

const input = { inputMessages: [], rememberedMessages: [], systemMessages: [], taggedSystemMessages: {} };
const toolResult = {
  kind: 'available',
  location: { name: 'São Paulo' },
  days: [{ minCelsius: 24, maxCelsius: 30, precipitationProbabilityPercent: 40 }],
};

function score(response: string, result: unknown = toolResult, kind = 'weather') {
  const output: ScorerRunOutputForAgent = [{
    id: 'assistant-message',
    role: 'assistant',
    createdAt: new Date(0),
    content: {
      format: 2,
      parts: [
        ...(result ? [{
          type: 'tool-invocation' as const,
          toolInvocation: { toolCallId: 'tool-call', toolName: 'lookupWeather', args: {}, state: 'result' as const, result },
        }] : []),
        { type: 'text', text: JSON.stringify({ response, kind }) },
      ],
    },
  }];
  return weatherAccuracy.run({ input, output });
}

test('gives full credit to location and measurements backed by the tool', async () => {
  expect((await score('Amanhã em Sao Paulo, entre 24 e 30 °C, com 40% de chance de chuva.')).score).toBe(1);
});

test('penalizes incorrect numbers even when the upper end of a range matches', async () => {
  expect((await score('Amanhã em São Paulo, de 22 a 30 °C, com 40% de chance de chuva.')).score).toBeCloseTo(2 / 3);
});

test('gives zero credit to wrong locations or forecasts without tool data', async () => {
  expect((await score('Recife terá 24 °C.')).score).toBe(0);
  expect((await score('São Paulo terá 24 °C.', null)).score).toBe(0);
});

test('skips clarification turns without a weather claim', async () => {
  expect((await score('Qual cidade?', null, 'clarification')).notScorable).toBeDefined();
});
