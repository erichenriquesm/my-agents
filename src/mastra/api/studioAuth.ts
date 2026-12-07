import { SimpleAuth } from '@mastra/core/server';
import { z } from 'zod';

const studioUsersSchema = z.array(z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,}$/),
}));

type StudioAuthEnvironment = Readonly<{
  STUDIO_ADMIN_USERS?: string;
  WEATHER_API_KEY?: string;
}>;

export function createStudioAuth(environment: StudioAuthEnvironment) {
  let configuredUsers: unknown;
  try {
    configuredUsers = JSON.parse(environment.STUDIO_ADMIN_USERS || '[]');
  } catch {
    throw new Error('STUDIO_ADMIN_USERS must be a JSON array.');
  }

  const parsed = studioUsersSchema.safeParse(configuredUsers);
  if (!parsed.success) {
    throw new Error('STUDIO_ADMIN_USERS requires an id, name and URL-safe token of at least 32 characters per user.');
  }

  const users = parsed.data;
  if (users.length === 0) throw new Error('Configure at least one Studio administrator.');

  const tokens = new Map<string, { id: string; name: string }>();
  const ids = new Set<string>();
  for (const { id, name, token } of users) {
    if (ids.has(id) || tokens.has(token) || token === environment.WEATHER_API_KEY) {
      throw new Error('Studio user IDs and tokens must be unique, and Studio tokens must differ from WEATHER_API_KEY.');
    }
    ids.add(id);
    tokens.set(token, { id, name });
  }

  return new SimpleAuth({ tokens: Object.setPrototypeOf(Object.fromEntries(tokens), null) });
}
