import { Mastra } from '@mastra/core/mastra';
import { KNOWLEDGE_ROUTES, MASTRA_KNOWLEDGE_PRINCIPALS_KEY } from '@mastra/server/server-adapter';
import { PostgresStoreVNext } from '@mastra/pg';
import {
  MastraStorageExporter,
  Observability,
  SensitiveDataFilter,
} from '@mastra/observability';
import { weatherAgent } from './agents/weatherAgent';
import { repositoryKnowledge, repositoryScope } from './knowledge/repositoryKnowledge';
import { createStudioAuth } from './api/studioAuth';
import { weatherMessagesRoute } from './api/weatherMessages';
import { weatherAccuracy } from './scorers/weatherAccuracy';
import { weatherTool } from './tools/weatherTool';
import { stopScheduleTool } from './tools/schedule-tools';

const connectionString = process.env.DATABASE_URL || 'postgresql://mastra:mastra@localhost:5432/mastra';
const studioAuth = createStudioAuth(process.env);
const development = process.env.MASTRA_DEV === 'true';

export const mastra = new Mastra({
  agents: { weatherAgent },
  knowledge: { repositoryKnowledge },
  scorers: { weatherAccuracy },
  server: {
    auth: studioAuth,
    middleware: development ? [{
      path: '/api/knowledge/*',
      handler: async (context, next) => {
        if (await studioAuth.getCurrentUser(context.req.raw)) {
          context.get('requestContext').set(MASTRA_KNOWLEDGE_PRINCIPALS_KEY, [repositoryScope]);
        }
        await next();
      },
    }] : [],
    apiRoutes: [
      weatherMessagesRoute,
      ...(development ? KNOWLEDGE_ROUTES : []),
    ],
  },
  tools: { stopScheduleTool, weatherTool },
  storage: new PostgresStoreVNext({
    id: 'mastra-storage',
    connectionString,
    observability: { connectionString, schemaName: 'mastra_observability' },
  }),
  observability: new Observability({
    configs: {
      default: {
        serviceName: 'mastra',
        exporters: [new MastraStorageExporter()],
        spanOutputProcessors: [new SensitiveDataFilter()],
      },
    },
  }),
});
