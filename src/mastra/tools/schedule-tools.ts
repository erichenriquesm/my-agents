import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

export const stopScheduleTool = createTool({
  id: 'stop_schedule',
  description: 'Stop a schedule by pausing it.',
  inputSchema: z.object({
    scheduleId: z.string().describe('Identifier of an existing schedule.'),
  }),
  execute: async ({ scheduleId }, { mastra }) => mastra!.schedules.pause(scheduleId),
});
