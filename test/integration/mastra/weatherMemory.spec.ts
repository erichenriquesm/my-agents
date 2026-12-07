import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { Memory } from '@mastra/memory';
import { PostgresStoreVNext } from '@mastra/pg';
import { createWeatherMessagesHandler } from '../../../src/mastra/api/weatherMessages';

const connectionString = process.env.WEATHER_TEST_DATABASE_URL;
const secret = 'test-weather-key';

function request(userId: string, input: string) {
  return new Request('http://localhost/v1/weather/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': secret },
    body: JSON.stringify({ user_id: userId, input }),
  });
}

function createTurnHandler(storage: PostgresStoreVNext) {
  const memory = new Memory({ storage, options: { lastMessages: 20 } });
  return createWeatherMessagesHandler(async (input, { thread, resource }) => {
    const existing = await memory.getThreadById({ threadId: thread, resourceId: resource });
    if (input !== 'E amanhã?') {
      if (!existing) await memory.createThread({ threadId: thread, resourceId: resource });
      await memory.saveMessages({
        messages: [{
          id: randomUUID(), threadId: thread, resourceId: resource, role: 'user', createdAt: new Date(),
          content: { format: 2, parts: [{ type: 'text', text: input }] },
        }],
      });
    }
    const history = existing ? await memory.recall({ threadId: thread, resourceId: resource }) : undefined;
    const city = history?.messages[0]?.content.parts.find(part => part.type === 'text')?.text;
    return {
      finishReason: 'stop',
      toolResults: [],
      object: { kind: 'clarification', response: city ? `Você quer a previsão para ${city}?` : 'De qual cidade?' },
    };
  }, () => secret);
}

test.skipIf(!connectionString)('TI-04 — persists isolated conversations and metrics after recreating the Postgres pools', async () => {
  const schemaName = 'weather_test_' + randomUUID().replaceAll('-', '');
  const makeStore = (id: string) => new PostgresStoreVNext({
    id,
    connectionString: connectionString!,
    schemaName,
    observability: { connectionString: connectionString!, schemaName: schemaName + '_obs' },
  });
  const first = makeStore('weather-test');
  const second = makeStore('weather-test-restarted');
  try {
    const beforeRestart = createTurnHandler(first);
    expect((await beforeRestart(request('alice', 'Recife'))).status).toBe(200);
    expect((await beforeRestart(request('bob', 'Curitiba'))).status).toBe(200);
    const timestamp = new Date();
    const writer = await first.getStore('observability');
    if (!writer) throw new Error('Missing PostgreSQL observability store');
    await writer.batchCreateMetrics({
      metrics: [{ metricId: randomUUID(), name: 'weather_test_duration_ms', value: 25, timestamp, labels: {} }],
    });
    await first.close();

    const reader = await second.getStore('observability');
    if (!reader) throw new Error('Missing PostgreSQL observability store');
    const result = await reader.getMetricAggregate({
      name: ['weather_test_duration_ms'],
      aggregation: 'avg',
      filters: { timestamp: { start: new Date(timestamp.getTime() - 1000) } },
    });
    expect(result).toMatchObject({ value: 25 });

    const afterRestart = createTurnHandler(second);
    const alice = await afterRestart(request('alice', 'E amanhã?'));
    const bob = await afterRestart(request('bob', 'E amanhã?'));
    const newUser = await afterRestart(request('carol', 'E amanhã?'));
    expect(await alice.json()).toEqual({ response: 'Você quer a previsão para Recife?' });
    expect(await bob.json()).toEqual({ response: 'Você quer a previsão para Curitiba?' });
    expect(await newUser.json()).toEqual({ response: 'De qual cidade?' });
  } finally {
    await first.close();
    await second.close();
  }
}, 10_000);
