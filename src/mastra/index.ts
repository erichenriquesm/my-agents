import { Mastra } from '@mastra/core/mastra';
import { SamplingStrategyType } from '@mastra/core/observability';
import { KNOWLEDGE_ROUTES } from '@mastra/server/server-adapter';
import { PostgresStoreVNext } from '@mastra/pg';
import {
  MastraStorageExporter,
  Observability,
  SensitiveDataFilter,
} from '@mastra/observability';
import { weatherAgent } from './agents/weatherAgent';
import { repositoryKnowledge } from './knowledge/repositoryKnowledge';
import { weatherMessagesRoute } from './api/weatherMessages';
import { weatherAccuracy } from './scorers/weatherAccuracy';
import { weatherTool } from './tools/weatherTool';
import { stopScheduleTool } from './tools/schedule-tools';

const connectionString = process.env.DATABASE_URL || 'postgresql://mastra:mastra@localhost:5432/mastra';

export const mastra = new Mastra({
  agents: { weatherAgent },
  knowledge: { repositoryKnowledge },
  scorers: { weatherAccuracy },
  server: {
    apiRoutes: [
      weatherMessagesRoute,
      ...(process.env.MASTRA_DEV === 'true' ? KNOWLEDGE_ROUTES : []),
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
        sampling: {
          type: SamplingStrategyType.CUSTOM,
          sampler: options => process.env.MASTRA_DEV === 'true' || options?.metadata?.weatherApi !== true,
        },
        exporters: [new MastraStorageExporter()],
        spanOutputProcessors: [new SensitiveDataFilter()],
      },
    },
  }),
});
