/**
 * Managing integration tokens (http/integrations.ts). These routes are login-only: they are
 * not in the token scope, so a token can never list, mint or revoke tokens.
 */
import type { FastifyInstance } from 'fastify';
import { createToken, listTokens, revokeToken } from '../../http/integrations.js';

export async function integrationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/integrations/tokens', async () => ({ tokens: listTokens() }));

  app.post<{ Body: { label?: unknown } }>('/api/integrations/tokens', async (req, reply) =>
    reply.code(201).send({ token: createToken(req.body?.label) }),
  );

  app.delete<{ Params: { id: string } }>('/api/integrations/tokens/:id', async (req, reply) => {
    if (!revokeToken(req.params.id)) return reply.code(404).send({ error: 'unknown token' });
    return { ok: true };
  });
}
