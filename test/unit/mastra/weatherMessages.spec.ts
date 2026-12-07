import { describe, expect, test } from 'bun:test';
import { createWeatherMessagesHandler, weatherMemoryAddress } from '../../../src/mastra/api/weatherMessages';

const secret = 'fake-weather-test-secret';
const body = { user_id: 'contact-1', input: 'Vai chover?' };
const clarification = {
  toolResults: [],
  finishReason: 'stop',
  object: { kind: 'clarification', response: 'De qual cidade?' },
};

function request(payload: unknown, key?: string) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (key) headers.set('x-api-key', key);
  return new Request('http://localhost/v1/weather/messages', {
    method: 'POST', headers, body: JSON.stringify(payload),
  });
}

describe('weather message API', () => {
  test('TU-01 and TI-01 — invalid input never runs the agent', async () => {
    const handle = createWeatherMessagesHandler(async () => {
      throw new Error('Unexpected agent call');
    }, () => secret);
    for (const input of [undefined, 42, '  ', 'x'.repeat(4001)]) {
      const response = await handle(request({ ...body, input }, secret));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', fields: ['input'] } });
    }
    const response = await handle(request({ ...body, user_id: ' ' }, secret));
    expect(await response.json()).toMatchObject({ error: { fields: ['user_id'] } });
  });

  test('TU-05 and TI-01 — rejects absent and invalid credentials before reading the body', async () => {
    let calls = 0;
    const handle = createWeatherMessagesHandler(async () => {
      calls++;
      return clarification;
    }, () => secret);
    for (const key of [undefined, 'wrong']) {
      const req = request(body, key);
      expect((await handle(req)).status).toBe(401);
      expect(req.bodyUsed).toBe(false);
    }
    expect(calls).toBe(0);
    expect((await createWeatherMessagesHandler(async () => clarification, () => undefined)(request(body, secret))).status).toBe(503);
  });

  test('TU-02 — derives a stable weather thread without exposing the identifier', () => {
    const address = weatherMemoryAddress('contact-1');
    expect(weatherMemoryAddress(' contact-1 ')).toEqual(address);
    expect(weatherMemoryAddress('contact-2').thread).not.toBe(address.thread);
    expect(address.thread).toMatch(/^weather-thread:[a-f0-9]{64}$/);
    expect(address.resource).toMatch(/^weather-user:[a-f0-9]{64}$/);
  });

  test('TI-03 — ignores model prose after weather provider failure', async () => {
    const handle = createWeatherMessagesHandler(async () => ({
      ...clarification,
      toolResults: [{ payload: { toolName: 'lookupWeather', result: { kind: 'unavailable' } } }],
    }), () => secret);
    const response = await handle(request(body, secret));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: 'WEATHER_UNAVAILABLE' } });
  });

  test('returns only forwardable text for clarification or supported weather answers', async () => {
    const handle = createWeatherMessagesHandler(async input => input === 'forecast'
      ? {
        ...clarification,
        toolResults: [{ payload: { toolName: 'lookupWeather', result: { kind: 'available' } } }],
        object: { kind: 'weather', response: 'Recife amanhã: 24 °C.' },
      }
      : clarification, () => secret);

    expect(await (await handle(request(body, secret))).json()).toEqual({ response: 'De qual cidade?' });
    expect(await (await handle(request({ ...body, input: 'forecast' }, secret))).json())
      .toEqual({ response: 'Recife amanhã: 24 °C.' });
  });

  test('serializes turns by identity and releases the reservation when execution finishes', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const handle = createWeatherMessagesHandler(async (_input, memory) => {
      if (memory.thread === weatherMemoryAddress(body.user_id).thread) {
        entered.resolve();
        await release.promise;
      }
      return clarification;
    }, () => secret);
    const first = handle(request(body, secret));
    await entered.promise;
    try {
      expect((await handle(request(body, secret))).status).toBe(409);
      expect((await handle(request({ ...body, user_id: 'contact-2' }, secret))).status).toBe(200);
    } finally {
      release.resolve();
      await first;
    }
    expect((await handle(request(body, secret))).status).toBe(200);
  });
});
