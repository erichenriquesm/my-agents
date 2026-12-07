import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { RequestContext } from '@mastra/core/request-context';
import { registerApiRoute } from '@mastra/core/server';
import { z } from 'zod';
import { repositoryKnowledge, repositoryKnowledgeDirectory, syncRepositoryKnowledge } from '../knowledge/repositoryKnowledge';
import { weatherTool } from '../tools/weatherTool';

const messageSchema = z.object({
  user_id: z.string().trim().min(1).max(256),
  input: z.string().max(4000).refine(value => value.trim().length > 0),
});
export const weatherAnswerSchema = z.object({
  response: z.string().trim().min(1),
  kind: z.enum(['weather', 'noData', 'clarification', 'outOfScope', 'knowledge']),
});

const errors = {
  UNAUTHORIZED: [401, 'Missing or invalid API key.'],
  INVALID_REQUEST: [400, 'Invalid request body.'],
  TURN_IN_PROGRESS: [409, 'A message is already being processed for this user.'],
  WEATHER_UNAVAILABLE: [502, 'Weather data is temporarily unavailable.'],
  MODEL_UNAVAILABLE: [502, 'The agent could not process this message.'],
  SERVICE_UNAVAILABLE: [503, 'The service is temporarily unavailable.'],
  REQUEST_TIMEOUT: [504, 'The request timed out.'],
} as const;

type ErrorCode = keyof typeof errors;
type WeatherToolOutcome = Readonly<{ payload: Readonly<{ toolName: string; isError?: boolean; result: unknown }> }>;
type WeatherGeneration = Readonly<{
  object: unknown;
  finishReason: string | undefined;
  toolResults: readonly WeatherToolOutcome[];
}>;

export function weatherMemoryAddress(userId: string) {
  const hash = createHash('sha256').update(userId.trim()).digest('hex');
  return { resource: 'weather-user:' + hash, thread: 'weather-thread:' + hash };
}

type RunTurn = (
  input: string,
  memory: ReturnType<typeof weatherMemoryAddress>,
  signal: AbortSignal,
) => Promise<WeatherGeneration>;

function validApiKey(provided: string | null, expected: string) {
  if (provided === null) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected));
}

const toolResultSchema = z.object({
  kind: z.enum(['available', 'partial', 'noData', 'notFound', 'unavailable']),
});

function isStorageError(error: unknown) {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if ('domain' in current && ['STORAGE', 'MEMORY'].includes(String(current.domain).toUpperCase())) return true;
  }
  return false;
}

export function createWeatherMessagesHandler(runTurn: RunTurn, readSecret: () => string | undefined) {
  const active = new Set<string>();

  return async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    const start = performance.now();

    const respond = (body: object, status: number, code?: ErrorCode) => {
      const event = { event: 'weather.messages', requestId, status, code, elapsedMs: Math.round(performance.now() - start) };
      if (status >= 500) console.warn(event);
      else console.info(event);
      return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
    };

    const fail = (code: ErrorCode, fields?: string[]) => {
      const [status, message] = errors[code];
      return respond({ error: { code, message, fields } }, status, code);
    };

    const secret = readSecret();
    if (!secret?.trim()) return fail('SERVICE_UNAVAILABLE');
    if (!validApiKey(request.headers.get('x-api-key'), secret)) return fail('UNAUTHORIZED');
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return fail('INVALID_REQUEST');
    }

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = messageSchema.safeParse(body);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.flatMap(issue =>
        typeof issue.path[0] === 'string' ? [issue.path[0]] : [],
      ))];
      return fail('INVALID_REQUEST', fields.length ? fields : undefined);
    }

    const { user_id: userId, input } = parsed.data;
    const memory = weatherMemoryAddress(userId);
    if (active.has(memory.thread)) return fail('TURN_IN_PROGRESS');
    active.add(memory.thread);
    const deadline = AbortSignal.timeout(20_000);
    const signal = AbortSignal.any([request.signal, deadline]);

    try {
      signal.throwIfAborted();
      const generation = await runTurn(input, memory, signal);
      signal.throwIfAborted();
      const outcomes = generation.toolResults
        .filter(({ payload }) => payload.toolName === 'lookupWeather' || payload.toolName === weatherTool.id)
        .map(({ payload }) => payload.isError ? undefined : toolResultSchema.safeParse(payload.result).data?.kind);
      if (outcomes.some(kind => kind === undefined || kind === 'unavailable')) return fail('WEATHER_UNAVAILABLE');

      const answer = weatherAnswerSchema.safeParse(generation.object);
      if (!answer.success || generation.finishReason !== 'stop') return fail('MODEL_UNAVAILABLE');
      if (answer.data.kind === 'weather' && !outcomes.some(kind => kind === 'available' || kind === 'partial')) {
        return fail('MODEL_UNAVAILABLE');
      }
      if (answer.data.kind === 'noData' && !outcomes.includes('noData')) return fail('MODEL_UNAVAILABLE');

      return respond({ response: answer.data.response }, 200);
    } catch (error) {
      if (signal.aborted) return fail('REQUEST_TIMEOUT');
      return fail(isStorageError(error) ? 'SERVICE_UNAVAILABLE' : 'MODEL_UNAVAILABLE');
    } finally {
      active.delete(memory.thread);
    }
  };
}

export const weatherMessagesRoute = registerApiRoute('/v1/weather/messages', {
  method: 'POST',
  createHandler: async ({ mastra }) => {
    const counts = await syncRepositoryKnowledge(repositoryKnowledge, repositoryKnowledgeDirectory());
    mastra.getLogger().info('Repository knowledge synchronized', counts);
    const agent = mastra.getAgent('weatherAgent');
    const handle = createWeatherMessagesHandler(async (input, memory, abortSignal) => {
      const requestContext = new RequestContext<{ weatherApi: boolean }>();
      requestContext.set('weatherApi', true);
      return await agent.generate(input, {
        memory,
        abortSignal,
        requestContext,
        maxSteps: 5,
        modelSettings: { maxRetries: 1, timeout: { totalMs: 20_000 } },
        structuredOutput: { schema: weatherAnswerSchema, errorStrategy: 'warn', jsonPromptInjection: 'auto' },
        tracingOptions: { hideInput: true, hideOutput: true, metadata: { weatherApi: true } },
      });
    }, () => process.env.WEATHER_API_KEY);

    return context => handle(context.req.raw);
  },
});
