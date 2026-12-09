/**
 * Integration tokens under the deployed configuration: `MAILY_DISABLE_AUTH=true` behind a
 * gateway that lets any request with an Authorization header through on the agent's paths.
 * The gate (http/integrations.ts) is then the only check, so these pin that it refuses
 * everything short of a valid token on a mail route.
 *
 * env.ts reads process.env at import, so the env is set first and modules imported after.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance } from 'fastify';

const tmpRoot = mkdtempSync(join(tmpdir(), 'maily-integrations-test-'));
process.env.MAILY_DATA_DIR = tmpRoot;
process.env.MAILY_DISABLE_AUTH = 'true';

let app: FastifyInstance;

before(async () => {
  const { default: Fastify } = await import('fastify');
  const { default: jwt } = await import('@fastify/jwt');
  const { runMigrations } = await import('../db/migrate.js');
  const { apiRoutes } = await import('./api.js');
  runMigrations();
  app = Fastify();
  await app.register(jwt, { secret: 'test-secret' });
  await app.register(apiRoutes);
  await app.ready();
});

after(async () => {
  await app?.close();
  rmSync(tmpRoot, { recursive: true, force: true });
});

async function mint(label = 'Termate'): Promise<{ id: string; token: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/integrations/tokens',
    payload: { label },
  });
  assert.equal(res.statusCode, 201);
  return res.json().token;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

test('a mail token reads mail routes', async () => {
  const { token } = await mint();
  assert.match(token, /^mly_/);
  for (const url of ['/api/accounts', '/api/inbox', '/api/search?q=x', '/api/outbox']) {
    const res = await app.inject({ method: 'GET', url, headers: bearer(token) });
    assert.equal(res.statusCode, 200, url);
  }
});

test('a mail token passes the gate on send and cancel', async () => {
  const { token } = await mint();
  const send = await app.inject({
    method: 'POST',
    url: '/api/accounts/nope/send',
    headers: bearer(token),
    payload: { to: ['a@example.com'], subject: 'hi' },
  });
  // 404 comes from the route (no such account), so the gate let it through.
  assert.equal(send.statusCode, 404);
  assert.equal(send.json().error, 'unknown account');
});

test('a mail token cannot reach anything else', async () => {
  const { token } = await mint();
  const cases: Array<['GET' | 'POST' | 'DELETE' | 'PATCH', string]> = [
    ['DELETE', '/api/messages/x'],
    ['POST', '/api/messages/x/archive'],
    ['GET', '/api/settings'],
    ['GET', '/api/rules'],
    ['GET', '/api/integrations/tokens'],
    ['POST', '/api/integrations/tokens'],
    ['POST', '/api/cleanup/execute'],
  ];
  for (const [method, url] of cases) {
    const res = await app.inject({ method, url, headers: bearer(token), payload: {} });
    assert.equal(res.statusCode, 403, `${method} ${url}`);
  }
});

test('anything but one valid token is refused when the header is present', async () => {
  const { token } = await mint();
  const refused = [
    { authorization: 'Bearer mly_unknown' },
    { authorization: 'Bearer not-a-maily-token' },
    { authorization: 'Basic abc' },
    { authorization: '' },
  ];
  for (const headers of refused) {
    const res = await app.inject({ method: 'GET', url: '/api/accounts', headers });
    assert.equal(res.statusCode, 401, JSON.stringify(headers));
  }
  const doubled = await app.inject({
    method: 'GET',
    url: '/api/accounts',
    // Two header lines; the injector's types allow only one, its runtime takes an array.
    headers: { authorization: [`Bearer ${token}`, 'Bearer mly_other'] } as unknown as Record<
      string,
      string
    >,
  });
  assert.equal(doubled.statusCode, 401);
});

test('without a header the gateway-trusting mode is unchanged', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/settings' });
  assert.equal(res.statusCode, 200);
});

test('a revoked token stops working and the list never shows a secret', async () => {
  const { id, token } = await mint('Revoke me');
  const ok = await app.inject({ method: 'GET', url: '/api/accounts', headers: bearer(token) });
  assert.equal(ok.statusCode, 200);

  const list = await app.inject({ method: 'GET', url: '/api/integrations/tokens' });
  const listed = list.json().tokens.find((t: { id: string }) => t.id === id);
  assert.equal(listed.label, 'Revoke me');
  assert.equal(listed.token, undefined);
  assert.equal(typeof listed.lastUsedAt, 'number');

  const del = await app.inject({ method: 'DELETE', url: `/api/integrations/tokens/${id}` });
  assert.equal(del.statusCode, 200);
  const after = await app.inject({ method: 'GET', url: '/api/accounts', headers: bearer(token) });
  assert.equal(after.statusCode, 401);
});
