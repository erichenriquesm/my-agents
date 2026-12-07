import { expect, test } from 'bun:test';
import { createStudioAuth } from '../../../src/mastra/api/studioAuth';

const users = [
  { id: 'eric', name: 'Eric', token: 'a'.repeat(32) },
  { id: 'ana', name: 'Ana', token: 'b'.repeat(32) },
];

const request = new Request('http://localhost:4111/api/agents');

test('authenticates individual Studio tokens as distinct users', async () => {
  const auth = createStudioAuth({ STUDIO_ADMIN_USERS: JSON.stringify(users) });
  for (const { id, name, token } of users) {
    expect(await auth.authenticateToken(token, request)).toEqual({ id, name });
  }
  expect(await auth.authenticateToken('constructor', request)).toBeNull();
});

test('rejects duplicate IDs, duplicate tokens and reuse of the weather API key', () => {
  for (const entries of [
    [users[0], { ...users[1], id: users[0].id }],
    [users[0], { ...users[1], token: users[0].token }],
  ]) {
    expect(() => createStudioAuth({ STUDIO_ADMIN_USERS: JSON.stringify(entries) })).toThrow('must be unique');
  }
  expect(() => createStudioAuth({
    STUDIO_ADMIN_USERS: JSON.stringify(users),
    WEATHER_API_KEY: users[0].token,
  })).toThrow('must differ from WEATHER_API_KEY');
});

test('requires at least one account and rejects malformed configuration', () => {
  expect(() => createStudioAuth({})).toThrow('Configure at least one');
  expect(() => createStudioAuth({ STUDIO_ADMIN_USERS: '{' })).toThrow('must be a JSON array');
});
