import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Knowledge } from '@mastra/core/knowledge';
import { PostgresStore } from '@mastra/pg';
import { repositoryScope, syncRepositoryKnowledge } from '../../../src/mastra/knowledge/repositoryKnowledge';

const connectionString = process.env.WEATHER_TEST_DATABASE_URL;

test.skipIf(!connectionString)('synchronizes repository Markdown in Postgres without duplicating unchanged documents', async () => {
  if (!connectionString) throw new Error('Missing test database');
  const directory = await mkdtemp(join(tmpdir(), 'repository-knowledge-'));
  const storage = new PostgresStore({
    id: 'knowledge-test',
    connectionString,
    schemaName: 'knowledge_test_' + randomUUID().replaceAll('-', ''),
  });
  const knowledge = new Knowledge({
    id: 'repository-knowledge-test',
    storage,
    scopes: { 'repository:$collection': { access: [{ principal: 'self', role: 'viewer' }] } },
  });
  const filename = join(directory, 'chuva.md');

  try {
    expect(await syncRepositoryKnowledge(knowledge, directory))
      .toEqual({ created: 0, updated: 0, unchanged: 0, removed: 0 });

    await writeFile(filename, '# Chuva\n\nExemplo inicial.');
    expect(await syncRepositoryKnowledge(knowledge, directory))
      .toEqual({ created: 1, updated: 0, unchanged: 0, removed: 0 });
    expect(await syncRepositoryKnowledge(knowledge, directory))
      .toEqual({ created: 0, updated: 0, unchanged: 1, removed: 0 });

    await writeFile(filename, '# Chuva\n\nExemplo revisado.');
    expect(await syncRepositoryKnowledge(knowledge, directory))
      .toEqual({ created: 0, updated: 1, unchanged: 0, removed: 0 });

    const db = await knowledge.getStorage();
    const read = await knowledge.readScopeFor([repositoryScope]);
    expect((await db.listPages({ read })).pages).toMatchObject([
      { key: 'chuva', body: '# Chuva\n\nExemplo revisado.' },
    ]);

    await unlink(filename);
    expect(await syncRepositoryKnowledge(knowledge, directory))
      .toEqual({ created: 0, updated: 0, unchanged: 0, removed: 1 });
    expect((await db.listPages({ read })).pages).toEqual([]);
  } finally {
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 10_000);
