import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Knowledge, knowledgeMemoryScopes } from '@mastra/core/knowledge';

export const repositoryScope = 'repository:shared';
const author = 'repository-sync';
const documentName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

export const repositoryKnowledge = new Knowledge({
  id: 'repository-knowledge',
  description: 'Shared knowledge versioned in the repository.',
  scopes: {
    ...knowledgeMemoryScopes(),
    'repository:$collection': {
      access: [{ principal: 'self', role: 'viewer' }],
    },
  },
  tools: { read: true },
});

export function repositoryKnowledgeDirectory(
  entrypoint = process.argv[1] ?? 'index.mjs',
  development = process.env.MASTRA_DEV === 'true',
) {
  const bundleDirectory = dirname(resolve(entrypoint));
  return development
    ? resolve(bundleDirectory, '..', '..', 'knowledge')
    : join(bundleDirectory, 'knowledge');
}

export async function syncRepositoryKnowledge(knowledge: Knowledge, directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter(entry => /\.md$/i.test(entry.name)).map(entry => {
    if (!entry.isFile() || !documentName.test(entry.name)) {
      throw new Error(`Invalid repository knowledge file: ${entry.name}`);
    }
    return entry.name;
  }).sort();
  const documents = [];
  for (const file of files) {
    const body = (await readFile(join(directory, file), 'utf8')).trim();
    const title = body.match(/^# ([^\n]+)$/m)?.[1].trim();
    if (!title) throw new Error(`Missing H1 title in repository knowledge file: ${file}`);
    documents.push({ path: file.slice(0, -3), name: title, body });
  }

  const counts = { created: 0, updated: 0, unchanged: 0, removed: 0 };
  for (const document of documents) {
    const { status } = await knowledge.upsertPage({ scope: repositoryScope, author, ...document });
    counts[status]++;
  }

  const paths = new Set(documents.map(document => document.path));
  const read = await knowledge.readScopeFor([repositoryScope]);
  const storage = await knowledge.getStorage();
  let cursor: string | undefined;

  do {
    const result = await storage.listPages({ read, cursor });
    for (const page of result.pages) {
      if (page.parentId !== page.scopeId || page.createdBy.author !== author || !page.key || paths.has(page.key)) continue;
      const removed = await knowledge.removePage({
        scope: repositoryScope,
        path: page.key,
        author,
        expected: { id: page.id, version: page.version },
      });
      if (removed) counts.removed++;
    }
    cursor = result.nextCursor;
  } while (cursor);

  return counts;
}
