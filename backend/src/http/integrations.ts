/**
 * Integration tokens: how another app's agent (a Termate session) reads and sends mail
 * without the login (ARCHITECTURE "Cross-cutting: integration tokens").
 *
 * The deployment runs `MAILY_DISABLE_AUTH=true` behind an SSO gateway, and the gateway
 * lets a request on the agent's paths through when it carries an Authorization header. So
 * this gate, not the gateway, is what stands between such a request and the mailbox: any
 * request with an Authorization header must hold one valid token and reach one allowed
 * route, or it is refused here, whatever `MAILY_DISABLE_AUTH` says.
 *
 * Token management and every route not listed below stay login-only, so a leaked token
 * can't mint another token, delete mail or change how Maily behaves.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CreatedIntegrationTokenDto, IntegrationTokenDto } from '@maily/shared';
import { env } from '../env.js';
import {
  deleteIntegrationToken,
  insertIntegrationToken,
  integrationTokenByHash,
  listIntegrationTokens,
  touchIntegrationToken,
  type IntegrationTokenRow,
} from '../db/queries.js';

/** Recognisable in logs and leak scanners, and never mistaken for a login JWT. */
const TOKEN_PREFIX = 'mly_';

/** The `mail` scope: find, read and send mail. `METHOD route-pattern`, as Fastify registers it. */
const MAIL_ROUTES = new Set([
  'GET /api/accounts',
  'GET /api/accounts/:id/folders',
  'GET /api/inbox',
  'GET /api/unified/:role',
  'GET /api/folders/:folderId/messages',
  'GET /api/accounts/:accountId/archived',
  'GET /api/accounts/:accountId/starred',
  'GET /api/search',
  'GET /api/messages/:id',
  'GET /api/messages/:id/thread',
  'GET /api/messages/:id/attachments/:attId',
  'GET /api/contacts',
  'GET /api/contacts/lookup',
  'POST /api/accounts/:id/send',
  'POST /api/accounts/:id/draft',
  'GET /api/outbox',
  'DELETE /api/outbox/:id',
]);

/** Stamping last-used more often than this is noise, and every stamp is a write. */
const TOUCH_INTERVAL_MS = 60_000;

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when an integration token authenticated the request (the login gate then passes it). */
    integrationToken?: IntegrationTokenRow;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toDto(row: IntegrationTokenRow): IntegrationTokenDto {
  return {
    id: row.id,
    label: row.label,
    scope: 'mail',
    createdAt: row.createdAt?.getTime() ?? 0,
    lastUsedAt: row.lastUsedAt ?? null,
  };
}

export function listTokens(): IntegrationTokenDto[] {
  return listIntegrationTokens().map(toDto);
}

/** Mint a mail token, returning the plaintext this once. */
export function createToken(label: unknown): CreatedIntegrationTokenDto {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const clean = (typeof label === 'string' ? label : '').trim().slice(0, 60) || 'Integration';
  const row = insertIntegrationToken(clean, hashToken(token), 'mail');
  return { ...toDto(row), token };
}

export function revokeToken(id: string): boolean {
  return deleteIntegrationToken(id);
}

/** The token record a presented secret belongs to, or null. */
export function verifyToken(token: string): IntegrationTokenRow | null {
  const hash = hashToken(token);
  const row = integrationTokenByHash(hash);
  if (!row) return null;
  // The lookup compared digests already; this closes the hash-collision case without
  // branching on how much of the secret matched (same reasoning as push/devices.ts).
  const expected = Buffer.from(row.tokenHash);
  const got = Buffer.from(hash);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  const now = Date.now();
  if (!row.lastUsedAt || now - row.lastUsedAt > TOUCH_INTERVAL_MS) {
    touchIntegrationToken(row.id, now);
  }
  return row;
}

/**
 * How many Authorization headers the request carries, empty ones included. The gateway
 * matches on the header's presence while Node keeps only the first value, so presence
 * decides here too, never the parsed value.
 */
function countAuthorization(req: FastifyRequest): number {
  let count = 0;
  for (let i = 0; i < req.raw.rawHeaders.length; i += 2) {
    if (req.raw.rawHeaders[i]?.toLowerCase() === 'authorization') count += 1;
  }
  return count;
}

async function refuse(reply: FastifyReply, code: 401 | 403, error: string): Promise<void> {
  if (code === 401) reply.header('WWW-Authenticate', 'Bearer');
  await reply.code(code).send({ error });
}

/**
 * onRequest hook for the protected API, ahead of the login gate. No Authorization header:
 * the login gate decides. A `mly_` bearer token: valid, and on a mail route, or refused.
 * Any other Authorization value is a login JWT, which only means something when in-app
 * auth is on; with it off, nothing behind this hook would check it, so it is refused.
 */
export async function integrationGate(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const headers = countAuthorization(req);
  if (headers === 0) return;
  if (headers > 1) return refuse(reply, 401, 'unauthorized');
  const value = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (!value) return refuse(reply, 401, 'unauthorized');
  if (!value.startsWith(TOKEN_PREFIX)) {
    if (env.disableAuth) return refuse(reply, 401, 'unauthorized');
    return;
  }
  const row = verifyToken(value);
  if (!row) return refuse(reply, 401, 'unauthorized');
  if (row.scope !== 'mail' || !MAIL_ROUTES.has(`${req.method} ${req.routeOptions.url}`)) {
    return refuse(reply, 403, 'integration tokens reach reading and sending mail only');
  }
  req.integrationToken = row;
}
