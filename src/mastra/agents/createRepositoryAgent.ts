import { Agent, type AgentConfig, type ToolsInput } from '@mastra/core/agent';
import { repositoryKnowledge, repositoryScope } from '../knowledge/repositoryKnowledge';

export function createRepositoryAgent<Id extends string, Tools extends ToolsInput>(
  config: Omit<AgentConfig<Id, Tools>, 'knowledge' | 'scopes'>,
) {
  return new Agent<Id, Tools>({
    ...config,
    knowledge: repositoryKnowledge,
    scopes: [repositoryScope],
  });
}
