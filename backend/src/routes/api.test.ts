/**
 * Characterization net for the protected HTTP API.
 * `routes/api.ts` is the 488-LOC god-file the next structural step splits by resource
 * (messages / folders / attachments / actions / contacts). Before moving any route,
 * these tests PIN the observable contract a split must preserve:
 *   - the JWT auth gate (401 without a token),
 *   - DTO shaping of the read routes (accounts, folders, message list + detail),
 *   - pagination param handling (limit honoured),
 *   - the action routes' LOCAL-FIRST behaviour and status codes: flags PATCH / delete
 *     tombstone / archive mutate the local DB and return synchronously; the IMAP
 *     propagation is fire-and-forget and — with no engine registered — is skipped,
 *     so the routes are exercisable without a live connection,
 *   - input validation (settings) and the empty-query short-circuits (search/contacts).
 *
 * They describe today's behaviour, not an ideal — a regression tripwire. Like the other
 * engine tests, `env.ts`/`db/client.ts` reach for `process.env` + the SQLite file at
 * import, so we set the env vars FIRST and dynamically import everything after.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { EmailAddress, FolderRole } from '@maily/shared';
import type * as StoreNS from '../imap/store.js';
import type * as SchemaNS from '../db/schema.js';
import type * as DbClientNS from '../db/client.js';
import type { ParsedMessage } from '../imap/types.js';

// Must be set before the db client / env (transitively) are imported.
const tmpRoot = mkdtempSync(join(tmpdir(), 'maily-api-test-'));
process.env.MAILY_DATA_DIR = tmpRoot;
process.env.JWT_SECRET = 'test-secret';
process.env.MASTER_PASSWORD = 'test-master';

let app: FastifyInstance;
let token: string;
let rawDb: (typeof DbClientNS)['db'];
let schema: typeof SchemaNS;
let store: typeof StoreNS;

before(async () => {
  const { default: Fastify } = await import('fastify');
  const { default: jwt } = await import('@fastify/jwt');
  const { runMigrations } = await import('../db/migrate.js');
  const client = await import('../db/client.js');
  schema = await import('../db/schema.js');
  store = await import('../imap/store.js');
  const { apiRoutes } = await import('./api.js');
  const { issueToken } = await import('../http/auth.js');

  runMigrations();
  rawDb = client.db;

  app = Fastify();
  // Mirror the real server: JWT plugin, then the encapsulated protected API plugin.
  await app.register(jwt, { secret: process.env.JWT_SECRET as string });
  await app.register(apiRoutes);
  await app.ready();
  token = issueToken(app);
});

after(async () => {
  await app?.close();
  rmSync(tmpRoot, { recursive: true, force: true });
});

// --- request helpers (all authenticated unless noted) ---
// `token` is minted in before(); read it at call time, not at module eval.
const auth = () => ({ authorization: `Bearer ${token}` });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
const send = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, headers: auth(), payload: payload as object });

// --- seed helpers (each test uses a fresh account so queries can't bleed) ---
function seedAccount(): string {
  const id = randomUUID();
  rawDb
    .insert(schema.accounts)
    .values({
      id,
      email: `${id}@example.com`,
      provider: 'imap',
      imapHost: 'imap.example.com',
      smtpHost: 'smtp.example.com',
    })
    .run();
  return id;
}

function seedFolder(accountId: string, role: FolderRole): string {
  const id = randomUUID();
  rawDb
    .insert(schema.folders)
    .values({ id, accountId, path: `${role}-${id}`, name: role, role })
    .run();
  return id;
}

/** Insert a message into a folder via the real store; override only what a test cares about. */
function seedMessage(
  accountId: string,
  folderId: string,
  role: FolderRole,
  overrides: Partial<ParsedMessage> = {},
): string {
  const to: EmailAddress[] = [{ name: 'Bob', address: 'bob@example.com' }];
  const parsed: ParsedMessage = {
    messageId: `<${randomUUID()}@example.com>`,
    gmMsgId: null,
    providerThreadId: null,
    inReplyTo: null,
    references: null,
    subject: 'Subject line',
    fromName: 'Alice',
    fromAddress: 'alice@example.com',
    to,
    cc: [],
    snippet: 'a short snippet',
    bodyText: 'plain text body',
    bodyHtml: '<p>html body</p>',
    bodyCalendar: null,
    sourcePath: null,
    sentAt: new Date('2025-01-01T00:00:00Z'),
    receivedAt: new Date('2025-01-01T00:00:05Z'),
    flags: { seen: false, flagged: false, answered: false, draft: false },
    attachments: [],
    ...overrides,
  };
  return store.upsertMessage(accountId, folderId, 100, parsed, role).id;
}

test('auth gate: protected route is 401 without a token, 200 with one', async () => {
  const anon = await app.inject({ method: 'GET', url: '/api/config' });
  assert.equal(anon.statusCode, 401);

  const ok = await get('/api/config');
  assert.equal(ok.statusCode, 200);
  assert.equal(typeof ok.json().cacheWindowDays, 'number');
});

test('GET /api/accounts shapes rows via toAccountDto', async () => {
  const accountId = seedAccount();
  const res = await get('/api/accounts');
  assert.equal(res.statusCode, 200);
  const row = res.json().find((a: { id: string }) => a.id === accountId);
  assert.ok(row, 'seeded account present');
  assert.equal(row.email, `${accountId}@example.com`);
  assert.equal(row.provider, 'imap');
  assert.ok('displayName' in row);
});

test('GET /api/accounts/:id/folders lists the account folders as DTOs', async () => {
  const accountId = seedAccount();
  const inbox = seedFolder(accountId, 'inbox');
  const res = await get(`/api/accounts/${accountId}/folders`);
  assert.equal(res.statusCode, 200);
  const folder = res.json().find((f: { id: string }) => f.id === inbox);
  assert.ok(folder);
  assert.equal(folder.role, 'inbox');
  assert.equal(folder.accountId, accountId);
});

test('GET /api/accounts/:id/folders reports per-folder unread counts', async () => {
  const accountId = seedAccount();
  const inbox = seedFolder(accountId, 'inbox');
  const sent = seedFolder(accountId, 'sent');
  seedMessage(accountId, inbox, 'inbox');
  seedMessage(accountId, inbox, 'inbox');
  seedMessage(accountId, inbox, 'inbox', {
    flags: { seen: true, flagged: false, answered: false, draft: false },
  });
  const trashed = seedMessage(accountId, inbox, 'inbox');
  rawDb
    .update(schema.messages)
    .set({ deletedAt: new Date() })
    .where(eq(schema.messages.id, trashed))
    .run();
  const res = await get(`/api/accounts/${accountId}/folders`);
  const byId = new Map(res.json().map((f: { id: string; unread: number }) => [f.id, f.unread]));
  assert.equal(byId.get(inbox), 2);
  assert.equal(byId.get(sent), 0);
});

test('GET /api/folders/:folderId/messages returns message DTOs, newest first, limit honoured', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const older = seedMessage(accountId, folderId, 'inbox', {
    subject: 'older',
    receivedAt: new Date('2025-01-01T00:00:00Z'),
  });
  const newer = seedMessage(accountId, folderId, 'inbox', {
    subject: 'newer',
    receivedAt: new Date('2025-02-01T00:00:00Z'),
  });
  rawDb
    .insert(schema.attachments)
    .values({
      messageId: newer,
      filename: 'newer.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 42,
      isInline: false,
    })
    .run();

  const all = await get(`/api/folders/${folderId}/messages`);
  assert.equal(all.statusCode, 200);
  const ids = all.json().map((m: { id: string }) => m.id);
  assert.deepEqual(ids, [newer, older], 'newest first');
  const first = all.json()[0];
  assert.equal(first.subject, 'newer');
  assert.deepEqual(first.to, [{ name: 'Bob', address: 'bob@example.com' }]);
  assert.equal(first.seen, false);
  assert.deepEqual(first.folderIds, [folderId]);
  assert.deepEqual(
    first.attachments.map((a: { filename: string }) => a.filename),
    ['newer.pdf'],
  );

  const limited = await get(`/api/folders/${folderId}/messages?limit=1`);
  assert.equal(limited.json().length, 1);
  assert.equal(limited.json()[0].id, newer);
});

test('GET /api/inbox merges every account inbox, newest first, excluding non-inbox mail', async () => {
  const accA = seedAccount();
  const accB = seedAccount();
  const inboxA = seedFolder(accA, 'inbox');
  const inboxB = seedFolder(accB, 'inbox');
  const sentB = seedFolder(accB, 'sent');

  const older = seedMessage(accA, inboxA, 'inbox', {
    subject: 'older inbox A',
    receivedAt: new Date('2025-03-01T00:00:00Z'),
  });
  const newer = seedMessage(accB, inboxB, 'inbox', {
    subject: 'newer inbox B',
    receivedAt: new Date('2025-04-01T00:00:00Z'),
  });
  const sent = seedMessage(accB, sentB, 'sent', {
    subject: 'sent — not an inbox',
    receivedAt: new Date('2025-05-01T00:00:00Z'),
  });

  const res = await get('/api/inbox');
  assert.equal(res.statusCode, 200);
  const ids = res.json().map((m: { id: string }) => m.id);
  assert.ok(ids.includes(newer) && ids.includes(older), 'both accounts present');
  assert.ok(!ids.includes(sent), 'non-inbox mail excluded');
  assert.ok(ids.indexOf(newer) < ids.indexOf(older), 'newest first across accounts');
});

test('GET /api/unified/:role merges that role across accounts; unknown role is 404', async () => {
  const accA = seedAccount();
  const accB = seedAccount();
  const sentA = seedFolder(accA, 'sent');
  const sentB = seedFolder(accB, 'sent');
  const inboxB = seedFolder(accB, 'inbox');

  const olderSent = seedMessage(accA, sentA, 'sent', {
    subject: 'older sent A',
    receivedAt: new Date('2025-03-01T00:00:00Z'),
  });
  const newerSent = seedMessage(accB, sentB, 'sent', {
    subject: 'newer sent B',
    receivedAt: new Date('2025-04-01T00:00:00Z'),
  });
  const inbox = seedMessage(accB, inboxB, 'inbox', {
    subject: 'inbox — not sent',
    receivedAt: new Date('2025-05-01T00:00:00Z'),
  });

  const res = await get('/api/unified/sent');
  assert.equal(res.statusCode, 200);
  const ids = res.json().map((m: { id: string }) => m.id);
  assert.ok(ids.includes(newerSent) && ids.includes(olderSent), 'both accounts present');
  assert.ok(!ids.includes(inbox), 'other-role mail excluded');
  assert.ok(ids.indexOf(newerSent) < ids.indexOf(olderSent), 'newest first across accounts');

  const bad = await get('/api/unified/custom');
  assert.equal(bad.statusCode, 404);
});

test('GET /api/unified/archived and /starred merge the smart views across accounts', async () => {
  const accA = seedAccount();
  const accB = seedAccount();
  const allA = seedFolder(accA, 'archive');
  const allB = seedFolder(accB, 'archive');
  const inboxB = seedFolder(accB, 'inbox');

  const archA = seedMessage(accA, allA, 'archive', {
    receivedAt: new Date('2025-03-01T00:00:00Z'),
    flags: { seen: true, flagged: true, answered: false, draft: false },
  });
  const archB = seedMessage(accB, allB, 'archive', {
    receivedAt: new Date('2025-04-01T00:00:00Z'),
  });
  // Also in B's inbox, so not archived — but starred, so it IS in All starred.
  const inInbox = seedMessage(accB, inboxB, 'inbox', {
    receivedAt: new Date('2025-05-01T00:00:00Z'),
    flags: { seen: false, flagged: true, answered: false, draft: false },
  });
  rawDb
    .insert(schema.messageFolders)
    .values({ messageId: inInbox, folderId: allB, uid: 101 })
    .run();

  const archived = (await get('/api/unified/archived')).json().map((m: { id: string }) => m.id);
  assert.ok(archived.includes(archA) && archived.includes(archB), 'both accounts archived');
  assert.ok(!archived.includes(inInbox), 'inbox members are not archived');
  assert.ok(archived.indexOf(archB) < archived.indexOf(archA), 'newest first across accounts');

  const starred = (await get('/api/unified/starred')).json().map((m: { id: string }) => m.id);
  assert.ok(starred.includes(archA) && starred.includes(inInbox), 'starred from both accounts');
  assert.ok(!starred.includes(archB), 'unstarred mail excluded');
});

test('GET /api/messages/:id returns the detail DTO; unknown id is 404', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const id = seedMessage(accountId, folderId, 'inbox', {
    cc: [{ name: null, address: 'c@x.com' }],
  });

  const res = await get(`/api/messages/${id}`);
  assert.equal(res.statusCode, 200);
  const dto = res.json();
  assert.equal(dto.id, id);
  assert.equal(dto.bodyText, 'plain text body');
  assert.equal(dto.bodyHtml, '<p>html body</p>');
  assert.deepEqual(dto.cc, [{ name: null, address: 'c@x.com' }]);

  const missing = await get(`/api/messages/${randomUUID()}`);
  assert.equal(missing.statusCode, 404);
});

test('PATCH /api/messages/:id/flags updates the local row and echoes the new flags', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const id = seedMessage(accountId, folderId, 'inbox');

  const res = await send('PATCH', `/api/messages/${id}/flags`, { seen: true });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, seen: true, flagged: false });

  // Local DB reflects the change synchronously (IMAP propagation is fire-and-forget).
  const detail = await get(`/api/messages/${id}`);
  assert.equal(detail.json().seen, true);

  const missing = await send('PATCH', `/api/messages/${randomUUID()}/flags`, { seen: true });
  assert.equal(missing.statusCode, 404);
});

test('DELETE /api/messages/:id tombstones locally so it drops out of the folder listing', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const id = seedMessage(accountId, folderId, 'inbox');

  const res = await send('DELETE', `/api/messages/${id}`);
  assert.equal(res.statusCode, 200);
  // The MOVE-to-Trash is now deferred into the outbox: the response carries the queued
  // action's id + dueAt so the client can mirror the undo window and cancel against it.
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(typeof body.outboxId, 'string');
  assert.equal(typeof body.dueAt, 'number');

  const listing = await get(`/api/folders/${folderId}/messages`);
  assert.ok(
    !listing.json().some((m: { id: string }) => m.id === id),
    'tombstoned message hidden from listing',
  );

  const missing = await send('DELETE', `/api/messages/${randomUUID()}`);
  assert.equal(missing.statusCode, 404);
});

test('POST /api/messages/:id/archive is 409 without an archive folder, 404 for unknown id', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const id = seedMessage(accountId, folderId, 'inbox');

  const noArchive = await send('POST', `/api/messages/${id}/archive`);
  assert.equal(noArchive.statusCode, 409);
  assert.equal(noArchive.json().error, 'no archive folder');

  const missing = await send('POST', `/api/messages/${randomUUID()}/archive`);
  assert.equal(missing.statusCode, 404);
});

test('PATCH /api/settings merges top-level keys and drops server settings', async () => {
  const bad = await send('PATCH', '/api/settings', ['not', 'an', 'object']);
  assert.equal(bad.statusCode, 400);

  const first = await send('PATCH', '/api/settings', { theme: 'dark', signature: 'Lars' });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json(), { ok: true });

  // A second device changing other keys must not revert the first device's edit.
  await send('PATCH', '/api/settings', { signature: null, pageSize: 50, undoSendSeconds: 0 });

  const read = (await get('/api/settings')).json();
  assert.equal(read.theme, 'dark');
  assert.equal(read.pageSize, 50);
  assert.equal('signature' in read, false, 'null removes a key');
  assert.equal('undoSendSeconds' in read, false, 'server settings never land in the prefs blob');
});

test('PATCH /api/settings/server validates, normalises and merges', async () => {
  assert.deepEqual((await get('/api/settings/server')).json(), {
    cleanupProtectedKeywords: [],
    cleanupNewsletterKeywords: [],
    cleanupColdKeepKeywords: [],
    undoSendSeconds: 10,
  });

  for (const body of [
    ['not', 'an', 'object'],
    { undoSendSeconds: -1 },
    { undoSendSeconds: 2.5 },
    { cleanupProtectedKeywords: 'warranty' },
    { cleanupProtectedKeywords: [1] },
    // Rejected whole: the valid key in a request with an unknown one doesn't apply.
    { undoSendSeconds: 5, theme: 'dark' },
  ]) {
    const res = await send('PATCH', '/api/settings/server', body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal((await get('/api/settings/server')).json().undoSendSeconds, 10);

  const saved = await send('PATCH', '/api/settings/server', {
    cleanupProtectedKeywords: [' Warranty ', 'warranty', '"garanti"', ''],
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().cleanupProtectedKeywords, ['warranty', 'garanti']);

  await send('PATCH', '/api/settings/server', { undoSendSeconds: 0 });
  const read = (await get('/api/settings/server')).json();
  assert.equal(read.undoSendSeconds, 0);
  assert.deepEqual(read.cleanupProtectedKeywords, ['warranty', 'garanti'], 'other keys kept');

  // Restore the built-in gate for the rest of this file's tests.
  await send('PATCH', '/api/settings/server', {
    cleanupProtectedKeywords: [],
    undoSendSeconds: 10,
  });
});

test('GET /api/search and /api/contacts short-circuit to [] on an empty query', async () => {
  const search = await get('/api/search?q=');
  assert.equal(search.statusCode, 200);
  assert.deepEqual(search.json(), []);

  const contacts = await get('/api/contacts?q=%20');
  assert.equal(contacts.statusCode, 200);
  assert.deepEqual(contacts.json(), []);
});

test('GET /api/search finds HTML body text and can expand a matching conversation', async () => {
  const accountId = seedAccount();
  const folderId = seedFolder(accountId, 'inbox');
  const parentMessageId = `<${randomUUID()}@example.com>`;
  const parent = seedMessage(accountId, folderId, 'inbox', {
    messageId: parentMessageId,
    subject: 'Conversation parent',
    bodyText: 'ordinary parent text',
    receivedAt: new Date('2025-06-01T00:00:00Z'),
  });
  const child = seedMessage(accountId, folderId, 'inbox', {
    inReplyTo: parentMessageId,
    subject: 'Re: Conversation parent',
    bodyText: null,
    bodyHtml: '<p>Mail body with a <strong>uniquethreadneedle</strong></p>',
    receivedAt: new Date('2025-06-02T00:00:00Z'),
  });

  const flat = await get('/api/search?q=uniquethreadneedle');
  assert.deepEqual(
    flat.json().map((m: { id: string }) => m.id),
    [child],
  );

  const threaded = await get('/api/search?q=uniquethreadneedle&threaded=1');
  assert.deepEqual(
    threaded.json().map((m: { id: string }) => m.id),
    [parent, child],
  );
});

test('GET contact intelligence aggregates direct mail, threads, timeline and attachments', async () => {
  const accountId = seedAccount();
  const inbox = seedFolder(accountId, 'inbox');
  const sentFolder = seedFolder(accountId, 'sent');
  const contactUid = randomUUID();
  rawDb
    .insert(schema.contacts)
    .values({
      email: 'person@example.com',
      name: 'Person Example',
      vcardUid: contactUid,
      href: `/contacts/${contactUid}.vcf`,
    })
    .run();

  const received = seedMessage(accountId, inbox, 'inbox', {
    providerThreadId: 'shared-thread',
    subject: 'Incoming document',
    fromAddress: 'PERSON@example.com',
    receivedAt: new Date('2025-01-02T10:00:00Z'),
  });
  const sent = seedMessage(accountId, sentFolder, 'sent', {
    providerThreadId: 'shared-thread',
    subject: 'Re: Incoming document',
    fromAddress: `${accountId}@example.com`,
    to: [{ name: 'Person Example', address: 'person@example.com' }],
    sentAt: new Date('2025-01-03T11:00:00Z'),
    receivedAt: new Date('2025-01-03T11:00:00Z'),
  });
  // The contact happened to be copied, but the message was neither from the contact
  // nor sent by this account, so it is not a direct communication.
  seedMessage(accountId, inbox, 'inbox', {
    subject: 'Unrelated group traffic',
    fromAddress: 'someone-else@example.com',
    to: [{ name: 'Person Example', address: 'person@example.com' }],
  });
  rawDb
    .insert(schema.attachments)
    .values({
      messageId: received,
      filename: 'contract.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1234,
      isInline: false,
    })
    .run();
  rawDb
    .insert(schema.attachments)
    .values({ messageId: received, filename: 'logo.png', isInline: true })
    .run();

  const res = await get(`/api/contacts/cards/${contactUid}/intelligence`);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.messageCount, 2);
  assert.equal(body.conversationCount, 1);
  assert.equal(body.firstCommunicationAt, '2025-01-02T10:00:00.000Z');
  assert.equal(body.lastReceivedAt, '2025-01-02T10:00:00.000Z');
  assert.equal(body.lastSentAt, '2025-01-03T11:00:00.000Z');
  assert.deepEqual(
    body.timeline.map((entry: { messageId: string; direction: string }) => [
      entry.messageId,
      entry.direction,
    ]),
    [
      [sent, 'sent'],
      [received, 'received'],
    ],
  );
  assert.equal(body.timeline[1].attachmentCount, 1, 'inline images are not activity files');
  assert.equal(body.recentAttachments.length, 1);
  assert.equal(body.recentAttachments[0].attachment.filename, 'contract.pdf');
});

test('with in-app auth on, a login JWT and an integration token both work', async () => {
  const created = await send('POST', '/api/integrations/tokens', { label: 'Agent' });
  assert.equal(created.statusCode, 201);
  const mailToken = created.json().token.token as string;
  const headers = { authorization: `Bearer ${mailToken}` };
  assert.equal(
    (await app.inject({ method: 'GET', url: '/api/accounts', headers })).statusCode,
    200,
  );
  assert.equal((await app.inject({ method: 'GET', url: '/api/rules', headers })).statusCode, 403);
  assert.equal((await get('/api/rules')).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/rules' })).statusCode, 401);
});
