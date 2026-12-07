import { expect, test } from 'bun:test';
import { repositoryKnowledgeDirectory } from '../../../src/mastra/knowledge/repositoryKnowledge';

test('uses the repository Markdown in dev and the bundled Markdown in production', () => {
  const entrypoint = '/workspace/my-agents/.mastra/output/index.mjs';
  expect(repositoryKnowledgeDirectory(entrypoint, true)).toBe('/workspace/my-agents/knowledge');
  expect(repositoryKnowledgeDirectory(entrypoint, false)).toBe('/workspace/my-agents/.mastra/output/knowledge');
});
