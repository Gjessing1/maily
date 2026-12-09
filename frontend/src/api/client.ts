/**
 * Typed HTTP client for the maily backend. Heavy payloads (bodies, attachment
 * bytes) come over HTTP per ARCHITECTURE §3. The JWT is attached to every
 * request; a 401 clears it and notifies listeners so the UI can bounce to login.
 */
import type {
  AccountDto,
  MoveTargetRole,
  AccountSyncStatusDto,
  AddressbookSettingsDto,
  CalendarEventInput,
  CalendarSettingsDto,
  CleanupDashboardDto,
  CleanupExecuteRequest,
  CleanupExecuteResultDto,
  CleanupKeepResultDto,
  CleanupKeptDto,
  CleanupMessagesDto,
  CleanupQueueStatusDto,
  CleanupSliceDto,
  CleanupSummaryDto,
  ContactCardDto,
  ContactCardInput,
  ContactDto,
  ContactDuplicateGroupDto,
  ContactEmailIntelligenceDto,
  ContactImportResult,
  ContactMergeInput,
  ContactMergeResult,
  DetachPreviewDto,
  DetachRequest,
  DetachStatusDto,
  EnrichmentStatusDto,
  EventDraftDto,
  FolderDto,
  CreatedIntegrationTokenDto,
  IntegrationTokenDto,
  MailRule,
  MailRuleInput,
  MessageDetailDto,
  MessageDto,
  OutboxEntry,
  PushSubscriptionDto,
  QueuedSendResult,
  RuleApplyResult,
  RulePreview,
  SaveDraftRequest,
  SaveDraftResult,
  SendMessageRequest,
  ServerConfigDto,
  ServerSettings,
  UploadDto,
} from '@maily/shared';
import {
  grantOfflineAccess,
  hasOfflineAccess,
  isOnline,
  isServerReachable,
  markServerReachable,
  markServerUnreachable,
  OFFLINE_READ_ONLY_MESSAGE,
  revokeOfflineAccess,
} from '../state/connectivity';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';
const TOKEN_KEY = 'maily.token';

let token: string | null = localStorage.getItem(TOKEN_KEY);
if (token) grantOfflineAccess();
const unauthorizedListeners = new Set<() => void>();

// True once the auth-config probe reports that maily's own login is disabled, i.e.
// the deployment is fronted by an external auth gateway (tinyauth). In that mode a
// 401 can only mean the gateway expired the session, so we re-auth through it rather
// than showing maily's (unusable) login screen.
//
// Persisted: when the gateway expires/reconfigures the session, its redirect to a
// cross-origin login page makes the config probe's fetch throw a CORS error — at
// which point we can no longer read the backend's authRequired flag. Remembering
// that this deployment IS gateway-fronted lets us bounce back through the gateway on
// that failure instead of dropping to maily's (disabled, unusable) login screen.
const EXTERNAL_AUTH_KEY = 'maily.externalAuth';
let externalAuthGateway = localStorage.getItem(EXTERNAL_AUTH_KEY) === 'true';

function setExternalAuthGateway(on: boolean): void {
  externalAuthGateway = on;
  if (on) localStorage.setItem(EXTERNAL_AUTH_KEY, 'true');
  else localStorage.removeItem(EXTERNAL_AUTH_KEY);
}

// Loop guard: a hard-navigate through the gateway lands back on the app shell (served
// from the SW cache) and re-runs the probe. If the gateway keeps failing the probe we
// must not machine-gun reloads, so suppress a fresh bounce within this window and let
// the caller fall through instead.
const RELOGIN_AT_KEY = 'maily.reloginAt';
const RELOGIN_MIN_INTERVAL_MS = 15_000;

/**
 * Hard-navigate the document through the external auth gateway so it can show its
 * login and bounce us back to a freshly-authed app shell. Going via an /api path is
 * deliberate: the service worker serves the app shell from cache (so a plain reload
 * never reaches the gateway), but passes /api straight to the network, where the
 * gateway intercepts the expired session. See backend GET /api/auth/relogin.
 * Returns false (without navigating) when guarded against a too-recent bounce.
 */
function gatewayRelogin(): boolean {
  const last = Number(sessionStorage.getItem(RELOGIN_AT_KEY) ?? 0);
  if (Date.now() - last < RELOGIN_MIN_INTERVAL_MS) return false;
  sessionStorage.setItem(RELOGIN_AT_KEY, String(Date.now()));
  window.location.assign(`${API_BASE}/api/auth/relogin`);
  return true;
}

/** Whether an external auth gateway is known to front this deployment (see above). */
export function isGatewayFronted(): boolean {
  return externalAuthGateway;
}

export function getToken(): string | null {
  return token;
}

export function setToken(value: string | null): void {
  token = value;
  if (value) {
    localStorage.setItem(TOKEN_KEY, value);
    grantOfflineAccess();
  } else {
    localStorage.removeItem(TOKEN_KEY);
    revokeOfflineAccess();
  }
}

/** Subscribe to forced-logout events (fired when the server rejects the token). */
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * How long a request may sit without an answer before we abort it. Mobile radios
 * love half-open connections (backgrounded PWA, dead Wi-Fi, tunnel): without a
 * deadline a fetch can hang for minutes, wedging the refresh spinner and the
 * in-flight guards that coalesce refreshes.
 */
const REQUEST_TIMEOUT_MS = 25_000;
const AUTH_CONFIG_TIMEOUT_MS = 5_000;
const RETRY_DELAY_MS = 750;

/** What a request that never reached maily is reported as. */
export const SERVER_UNREACHABLE_MESSAGE = 'Can’t reach the server';

/**
 * True when a response came from something in front of maily rather than maily itself:
 * a tunnel or reverse proxy answering for a server that is down (Cloudflare's 52x/530,
 * Caddy's 502), a captive portal, or anything else serving an HTML page where the API
 * serves JSON. Maily's own errors — including its 502/503 for an upstream IMAP failure —
 * are always JSON, so the content type is what tells the two apart.
 */
function isGatewayResponse(res: Response): boolean {
  // An auth gateway's login challenge is an auth answer, handled as one by the caller.
  if (res.status === 401 || res.status === 403) return false;
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (type.includes('application/json')) return false;
  if (type.includes('text/html')) return true;
  return res.status === 502 || res.status === 503 || res.status === 504 || res.status >= 520;
}

/** An error body fit to show a person: never a proxy's HTML page. */
function errorDetail(res: Response, body: string): string {
  if (!body || /^\s*</.test(body))
    return `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  return body;
}

const PROBE_INTERVAL_MS = 15_000;
let probeTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The server stopped answering: go read-only on cached mail and keep asking, cheaply,
 * until it answers again. The public auth-config probe is the question — tiny, no token,
 * and served by maily itself — and it also notices a gateway session that expired while
 * the server was away. A real request that succeeds in the meantime ends the loop too.
 */
function serverUnreachable(): void {
  markServerUnreachable();
  if (probeTimer !== undefined) return;
  const probe = async () => {
    probeTimer = undefined;
    if (isServerReachable()) return;
    if (isOnline() && (await probeServer())) return;
    probeTimer = setTimeout(() => void probe(), PROBE_INTERVAL_MS);
  };
  probeTimer = setTimeout(() => void probe(), PROBE_INTERVAL_MS);
}

/** One reachability check. Resolves true once the server (or its gateway) answered. */
async function probeServer(): Promise<boolean> {
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${API_BASE}/api/auth/config`,
      { redirect: 'manual', cache: 'no-store' },
      AUTH_CONFIG_TIMEOUT_MS,
    );
  } catch {
    return false;
  }
  if (res.ok && !isGatewayResponse(res)) {
    markServerReachable();
    return true;
  }
  // The gateway is up and asking for a login: the session expired while we were away.
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {
    markServerReachable();
    if (externalAuthGateway) gatewayRelogin();
    return true;
  }
  return false;
}

// Coming back to the foreground is the moment someone is looking — ask right away
// instead of waiting out the interval.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !isServerReachable() && isOnline()) {
      void probeServer();
    }
  });
}

function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  // GETs are idempotent, so a network failure/timeout gets one quick retry —
  // enough to ride out a Wi-Fi↔cellular handover or a dropped radio wake-up
  // without turning every list refresh into a user-visible error. Mutations
  // (POST/PATCH/DELETE) never retry: a timed-out send may still have committed.
  const method = (init.method ?? 'GET').toUpperCase();
  if (!isOnline()) {
    throw new ApiError(0, method === 'GET' ? 'offline' : OFFLINE_READ_ONLY_MESSAGE);
  }
  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE}${path}`, { ...init, headers });
  } catch (err) {
    if (method !== 'GET') {
      throw new ApiError(0, err instanceof DOMException ? 'request timed out' : 'network error');
    }
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    try {
      res = await fetchWithTimeout(`${API_BASE}${path}`, { ...init, headers });
    } catch {
      // Two failures in a row with the device online: the server is not there.
      serverUnreachable();
      throw new ApiError(0, SERVER_UNREACHABLE_MESSAGE);
    }
  }

  if (isGatewayResponse(res)) {
    serverUnreachable();
    throw new ApiError(res.status, SERVER_UNREACHABLE_MESSAGE);
  }
  markServerReachable();

  if (res.status === 401) {
    // Gateway-fronted deployment: the 401 is the external gateway, not maily.
    // Bounce through it to re-auth instead of dropping to maily's login screen.
    if (externalAuthGateway) {
      gatewayRelogin();
      throw new ApiError(401, 'reauthenticating');
    }
    setToken(null);
    unauthorizedListeners.forEach((l) => l());
    throw new ApiError(401, 'unauthorized');
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ApiError(res.status, errorDetail(res, detail));
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** How the "Review by sender" group list is ordered. */
export type GroupSort = 'bytes' | 'count' | 'name';

/** Cleanup group-list paging/search: a domain substring (`q`), a page `offset`, thresholds. */
interface GroupPage {
  q?: string;
  offset?: number;
  years?: number;
  minMb?: number;
  /** Sort order for the sender list (default 'bytes'). */
  sort?: GroupSort;
  /** Hide senders with fewer than this many messages. */
  minMsgs?: number;
  /** Hide senders smaller than this many MB (estimated). */
  minSizeMb?: number;
}

/** Build the `?q=…&offset=…&years=…` query for a slice request (omitting empty parts). */
function groupQuery(opts: GroupPage): string {
  const p = new URLSearchParams();
  if (opts.q?.trim()) p.set('q', opts.q.trim());
  if (opts.offset) p.set('offset', String(opts.offset));
  if (opts.years) p.set('years', String(opts.years));
  if (opts.minMb) p.set('minMb', String(opts.minMb));
  if (opts.sort && opts.sort !== 'bytes') p.set('sort', opts.sort);
  if (opts.minMsgs) p.set('minMsgs', String(opts.minMsgs));
  if (opts.minSizeMb) p.set('minSizeMb', String(opts.minSizeMb));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Shared options for the paged list endpoints; `unread` asks for only-unseen rows. */
interface ListOpts {
  limit?: number;
  before?: number;
  unread?: boolean;
}

function listQs(opts: ListOpts): string {
  const qs = new URLSearchParams();
  if (opts.limit) qs.set('limit', String(opts.limit));
  if (opts.before) qs.set('before', String(opts.before));
  if (opts.unread) qs.set('unread', '1');
  return qs.toString() ? `?${qs}` : '';
}

export const api = {
  /**
   * Public probe (no token): whether the backend requires in-app login. Returns
   * `{ authRequired: false }` when the deployment is fronted by external SSO
   * (backend MAILY_DISABLE_AUTH), letting the UI skip the login screen.
   */
  async authConfig(): Promise<{ authRequired: boolean }> {
    // The service worker + IndexedDB cache are enough to start a previously
    // authenticated browser offline. Do not navigate through the SSO gateway: that
    // route is deliberately network-only and would replace the cached shell with the
    // browser's offline error page.
    if (!isOnline()) return { authRequired: !hasOfflineAccess() };
    try {
      // `redirect: 'manual'` makes a gateway's login redirect visible as an
      // `opaqueredirect` instead of a thrown CORS error — so a throw below can only
      // mean the server is unreachable, and must never navigate through the gateway.
      const res = await fetchWithTimeout(
        `${API_BASE}/api/auth/config`,
        { redirect: 'manual' },
        AUTH_CONFIG_TIMEOUT_MS,
      );
      if (isGatewayResponse(res)) {
        // A proxy answering for a server that is down. Open the cached mail.
        serverUnreachable();
        return { authRequired: !(externalAuthGateway || hasOfflineAccess()) };
      }
      markServerReachable();
      if (res.ok) {
        const cfg = (await res.json()) as { authRequired: boolean };
        setExternalAuthGateway(!cfg.authRequired);
        if (!cfg.authRequired) grantOfflineAccess();
        return cfg;
      }
      // A 401/403 (or a redirect to a login page) on this PUBLIC endpoint can only
      // come from an external auth gateway — maily's own auth never gates it. So the
      // session expired at the gateway: bounce through it rather than show maily's
      // login. Other failures (5xx) fall through to the maily-login fallback, which
      // also avoids a redirect loop when the backend itself is down.
      if (res.status === 401 || res.status === 403 || res.type === 'opaqueredirect') {
        setExternalAuthGateway(true);
        gatewayRelogin();
        return { authRequired: false }; // navigating away; the value is moot
      }
    } catch {
      // A network failure or timeout — the gateway's login redirect no longer lands
      // here (see `redirect: 'manual'` above). The server is unreachable, so this must
      // NOT navigate through the gateway: that route is network-only, and on a down
      // server it replaces the cached app with the browser's (or the Android shell's)
      // connection-error page. Open the cached mail read-only instead.
      serverUnreachable();
      return { authRequired: !(externalAuthGateway || hasOfflineAccess()) };
    }
    // Only reached on a true ambiguity (no prior gateway knowledge, or the loop guard
    // suppressed a bounce): when we DO know a gateway fronts us, stay out of the login
    // screen and let the cached shell ride until the gateway recovers.
    return { authRequired: !externalAuthGateway };
  },

  /** Exchange the master password for a JWT. Does not auto-attach a token. */
  async login(password: string): Promise<string> {
    if (!isOnline()) throw new ApiError(0, OFFLINE_READ_ONLY_MESSAGE);
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) throw new ApiError(res.status, 'invalid password');
    const { token: t } = (await res.json()) as { token: string };
    setToken(t);
    return t;
  },

  accounts: () => request<AccountDto[]>('/api/accounts'),

  folders: (accountId: string) => request<FolderDto[]>(`/api/accounts/${accountId}/folders`),

  syncStatus: () => request<AccountSyncStatusDto[]>('/api/sync/status'),

  enrichmentStatus: () => request<EnrichmentStatusDto>('/api/enrichment/status'),

  config: () => request<ServerConfigDto>('/api/config'),

  /** UI preferences, synced across devices. */
  getSettings: () => request<Record<string, unknown>>('/api/settings'),
  /** Merge patch: send only the changed keys; `null` removes one. */
  patchSettings: (patch: Record<string, unknown>) =>
    request<{ ok: boolean }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  /** Settings the server acts on (cleanup keyword lists, undo-send window). */
  serverSettings: () => request<ServerSettings>('/api/settings/server'),
  patchServerSettings: (patch: Partial<ServerSettings>) =>
    request<ServerSettings>('/api/settings/server', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  messages: (folderId: string, opts: ListOpts = {}) =>
    request<MessageDto[]>(`/api/folders/${folderId}/messages${listQs(opts)}`),

  /** Virtual "Unified Inbox": every account's inbox merged newest-first. */
  unifiedInbox: (opts: ListOpts = {}) => request<MessageDto[]>(`/api/inbox${listQs(opts)}`),

  /** Virtual unified view for any mergeable role ("All sent", "All drafts", …), or the
   * `archived` / `starred` smart views merged across accounts. */
  unified: (role: string, opts: ListOpts = {}) =>
    request<MessageDto[]>(`/api/unified/${role}${listQs(opts)}`),

  /** Virtual "Archived" view for an account (archive folder minus inbox/sent/…). */
  archived: (accountId: string, opts: ListOpts = {}) =>
    request<MessageDto[]>(`/api/accounts/${accountId}/archived${listQs(opts)}`),

  /** Virtual "Starred" view for an account (every \Flagged message, provider-agnostic). */
  starred: (accountId: string, opts: ListOpts = {}) =>
    request<MessageDto[]>(`/api/accounts/${accountId}/starred${listQs(opts)}`),

  message: (id: string) => request<MessageDetailDto>(`/api/messages/${id}`),

  /** Whole conversation (thread) for a message — light rows, oldest-first. */
  thread: (id: string) => request<MessageDto[]>(`/api/messages/${id}/thread`),

  setFlags: (id: string, flags: { seen?: boolean; flagged?: boolean }) =>
    request<{ ok: boolean; seen: boolean; flagged: boolean }>(`/api/messages/${id}/flags`, {
      method: 'PATCH',
      body: JSON.stringify(flags),
    }),

  /** Soft-delete → move to Trash (server tombstones + moves on IMAP out-of-band). */
  deleteMessage: (id: string) =>
    request<{ ok: boolean; outboxId?: string; dueAt?: number }>(`/api/messages/${id}`, {
      method: 'DELETE',
    }),

  /**
   * Archive → queue a deferred MOVE to the Archive folder (no tombstone). Returns the outbox id
   * + dueAt so the undo window can mirror the server's, and Undo can cancel it (see state/undo).
   */
  archiveMessage: (id: string) =>
    request<{ ok: boolean; outboxId?: string; dueAt?: number }>(`/api/messages/${id}/archive`, {
      method: 'POST',
    }),

  /**
   * Report spam (`junk`) / Not spam (`inbox`) → queue a deferred MOVE between role folders.
   * Same outbox id + `dueAt` contract as archive, so it's undoable from the snackbar.
   */
  moveMessage: (id: string, role: MoveTargetRole) =>
    request<{ ok: boolean; outboxId?: string; dueAt?: number }>(`/api/messages/${id}/move`, {
      method: 'POST',
      body: JSON.stringify({ role }),
    }),

  /** Restore a trashed message → MOVE back to the Inbox and clear the tombstone (awaited). */
  restoreMessage: (id: string) =>
    request<{ ok: boolean }>(`/api/messages/${id}/restore`, { method: 'POST' }),

  /** Delete forever (Trash only): EXPUNGE the provider's copy, then purge the local one. */
  deleteMessageForever: (id: string) =>
    request<{ ok: boolean }>(`/api/messages/${id}/forever`, { method: 'DELETE' }),

  /**
   * Queue a send into the server-owned outbox. Returns the outbox id + `dueAt` (when it will
   * actually fire). The send commits server-side at `dueAt` even if the app closes; cancel
   * within the window via `cancelOutbox` (undo-send) — see state/undo.ts.
   */
  send: (accountId: string, msg: SendMessageRequest) =>
    request<QueuedSendResult>(`/api/accounts/${accountId}/send`, {
      method: 'POST',
      body: JSON.stringify(msg),
    }),

  /** Pending/scheduled sends still in the outbox (Scheduled/Outbox view). */
  listOutbox: () => request<{ entries: OutboxEntry[] }>(`/api/outbox`),

  /** Cancel a queued outbox action (undo-send / undo delete-archive). 409 ⇒ already committed. */
  cancelOutbox: (id: string) =>
    request<{ canceled: boolean }>(`/api/outbox/${id}`, { method: 'DELETE' }),

  /** Save a draft → APPEND to the account's \Drafts mailbox (syncs across devices). */
  saveDraft: (accountId: string, msg: SaveDraftRequest) =>
    request<SaveDraftResult>(`/api/accounts/${accountId}/draft`, {
      method: 'POST',
      body: JSON.stringify(msg),
    }),

  /** Stream a composer attachment to the backend's staging dir; returns a send handle. */
  async uploadAttachment(file: File): Promise<UploadDto> {
    if (!isOnline()) throw new ApiError(0, OFFLINE_READ_ONLY_MESSAGE);
    const qs = new URLSearchParams({ filename: file.name });
    if (file.type) qs.set('type', file.type);
    const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const res = await fetch(`${API_BASE}/api/uploads?${qs}`, {
      method: 'POST',
      headers,
      body: file,
    });
    if (!res.ok)
      throw new ApiError(res.status, (await res.text().catch(() => '')) || 'upload failed');
    return (await res.json()) as UploadDto;
  },

  /** Discard a staged upload (chip removed before send). */
  deleteUpload: (uploadId: string) =>
    request<{ ok: boolean }>(`/api/uploads/${uploadId}`, { method: 'DELETE' }),

  search: (q: string, opts: { accountId?: string; limit?: number; threaded?: boolean } = {}) => {
    const qs = new URLSearchParams({ q });
    if (opts.accountId) qs.set('accountId', opts.accountId);
    if (opts.limit) qs.set('limit', String(opts.limit));
    if (opts.threaded) qs.set('threaded', '1');
    return request<MessageDto[]>(`/api/search?${qs}`);
  },

  /** Contact autocomplete from the cached CardDAV addressbook. */
  contacts: (q: string, limit = 8) => {
    const qs = new URLSearchParams({ q });
    qs.set('limit', String(limit));
    return request<ContactDto[]>(`/api/contacts?${qs}`);
  },

  /** Discovered address books + active/default selection. */
  addressbooks: () => request<AddressbookSettingsDto>('/api/contacts/addressbooks'),

  /** Set which books are active + the default create target; returns the new state. */
  setAddressbooks: (active: string[] | null, def: string | null) =>
    request<AddressbookSettingsDto>('/api/contacts/addressbooks', {
      method: 'PUT',
      body: JSON.stringify({ active, default: def }),
    }),

  /** Whole-card management (CardDAV write-back) for the Contacts manager. */
  contactCards: () => request<ContactCardDto[]>('/api/contacts/cards'),

  /** Cards already filing this address — drives the reader's unknown-sender prompt. */
  contactLookup: (email: string) =>
    request<{ email: string; cards: ContactCardDto[] }>(
      `/api/contacts/lookup?email=${encodeURIComponent(email)}`,
    ),

  /** Cards that look like the same person, across every address book (advisory). */
  contactDuplicates: () => request<ContactDuplicateGroupDto[]>('/api/contacts/cards/duplicates'),

  /** Fold `others` into `primary` and delete them — always user-confirmed. */
  mergeContactCards: (primary: string, others: string[]) =>
    request<ContactMergeResult>('/api/contacts/cards/merge', {
      method: 'POST',
      body: JSON.stringify({ primary, others } satisfies ContactMergeInput),
    }),

  /** One card's rich detail by key (UID, or href for UID-less cards). */
  contactCard: (key: string) =>
    request<ContactCardDto>(`/api/contacts/cards/${encodeURIComponent(key)}`),

  /** Read-only message activity derived for all addresses on one card. */
  contactEmailIntelligence: (key: string) =>
    request<ContactEmailIntelligenceDto>(
      `/api/contacts/cards/${encodeURIComponent(key)}/intelligence`,
    ),

  createContactCard: (input: ContactCardInput) =>
    request<ContactCardDto>('/api/contacts/cards', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateContactCard: (key: string, input: ContactCardInput) =>
    request<ContactCardDto>(`/api/contacts/cards/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),

  deleteContactCard: (key: string) =>
    request<{ ok: boolean }>(`/api/contacts/cards/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),

  /** Discovered CalDAV calendars + the default event target; `refresh` rediscovers now. */
  calendars: (refresh = false) =>
    request<CalendarSettingsDto>(`/api/calendar/calendars${refresh ? '?refresh=1' : ''}`),

  /** Set the default calendar for new events; returns the new state. */
  setDefaultCalendar: (def: string | null) =>
    request<CalendarSettingsDto>('/api/calendar/calendars', {
      method: 'PUT',
      body: JSON.stringify({ default: def }),
    }),

  /** Pre-fill suggestions for "Add to calendar" (invite/reservation drafts, best first). */
  eventDrafts: (messageId: string) =>
    request<EventDraftDto[]>(`/api/messages/${messageId}/event-drafts`),

  /** Write one confirmed event to the chosen calendar (server default when omitted). */
  addToCalendar: (messageId: string, input: CalendarEventInput) =>
    request<{ ok: boolean; calendar: string }>(`/api/messages/${messageId}/calendar-event`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  /**
   * Import a `.vcf` (one or many cards) or a contacts `.csv` into a book (default when
   * omitted). The format is sniffed from the content, not the file name.
   */
  importContacts: (text: string, addressbook?: string | null) =>
    request<ContactImportResult>('/api/contacts/cards/import', {
      method: 'POST',
      body: JSON.stringify({
        ...(/BEGIN:VCARD/i.test(text) ? { vcard: text } : { csv: text }),
        addressbook: addressbook ?? null,
      }),
    }),

  // ── Cleanup Dashboard (analytics + execution) ────────────────────────────────
  cleanup: {
    summary: () => request<CleanupSummaryDto>('/api/cleanup/summary'),
    /** The whole dashboard in one round-trip, memoised against the backend's data version. */
    dashboard: (opts: { years?: number; minMb?: number } = {}) =>
      request<CleanupDashboardDto>(`/api/cleanup/dashboard${groupQuery(opts)}`),
    storage: (opts: GroupPage = {}) =>
      request<CleanupSliceDto>(`/api/cleanup/storage${groupQuery(opts)}`),
    coldStorage: (years?: number, opts: GroupPage = {}) =>
      request<CleanupSliceDto>(`/api/cleanup/cold-storage${groupQuery({ ...opts, years })}`),
    large: (minMb?: number, opts: GroupPage = {}) =>
      request<CleanupSliceDto>(`/api/cleanup/large${groupQuery({ ...opts, minMb })}`),
    newsletters: (opts: GroupPage = {}) =>
      request<CleanupSliceDto>(`/api/cleanup/newsletters${groupQuery(opts)}`),
    /** Drill a delete-eligible slice down to messages, optionally sender-scoped/searched. */
    messages: (opts: {
      slice: string;
      domain?: string;
      q?: string;
      years?: number;
      minMb?: number;
      limit?: number;
      offset?: number;
    }) => {
      const q = new URLSearchParams({ slice: opts.slice });
      if (opts.domain) q.set('domain', opts.domain);
      if (opts.q) q.set('q', opts.q);
      if (opts.years) q.set('years', String(opts.years));
      if (opts.minMb) q.set('minMb', String(opts.minMb));
      if (opts.limit) q.set('limit', String(opts.limit));
      if (opts.offset) q.set('offset', String(opts.offset));
      return request<CleanupMessagesDto>(`/api/cleanup/messages?${q.toString()}`);
    },
    /** Queue a delete-eligible slice for trashing (server re-validates the safety gate). */
    execute: (body: CleanupExecuteRequest) =>
      request<CleanupExecuteResultDto>('/api/cleanup/execute', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    /** Preserve (keep=true) or release (keep=false) messages from every cleanup slice. */
    keep: (messageIds: string[], keep: boolean) =>
      request<CleanupKeepResultDto>('/api/cleanup/keep', {
        method: 'POST',
        body: JSON.stringify({ messageIds, keep }),
      }),
    /** The manually-guarded messages (cleanup_keep) — the "Guarded mail" section. */
    kept: (opts: { limit?: number; offset?: number } = {}) => {
      const q = new URLSearchParams();
      if (opts.limit) q.set('limit', String(opts.limit));
      if (opts.offset) q.set('offset', String(opts.offset));
      const qs = q.toString();
      return request<CleanupKeptDto>(`/api/cleanup/kept${qs ? `?${qs}` : ''}`);
    },
    /** Trash-queue progress for the "Moving N to Trash…" readout. */
    queueStatus: () => request<CleanupQueueStatusDto>('/api/cleanup/queue'),
    /** Empty a trash folder LOCALLY — reclaim disk, keep a no-resync tombstone (provider untouched). */
    purgeTrash: (folderId: string) =>
      request<{ purged: number }>('/api/cleanup/purge-trash', {
        method: 'POST',
        body: JSON.stringify({ folderId }),
      }),
  },

  /** Detach-to-local (delete from the provider, keep the full copy on this server). */
  detach: {
    status: () => request<DetachStatusDto>('/api/detach/status'),
    dryRun: (req: DetachRequest) =>
      request<DetachPreviewDto>('/api/detach/dry-run', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    run: (req: DetachRequest) =>
      request<DetachStatusDto>('/api/detach/run', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
  },

  /** Bearer tokens another app's agent (Termate) uses to read and send mail. */
  integrations: {
    list: () =>
      request<{ tokens: IntegrationTokenDto[] }>('/api/integrations/tokens').then((r) => r.tokens),
    create: (label: string) =>
      request<{ token: CreatedIntegrationTokenDto }>('/api/integrations/tokens', {
        method: 'POST',
        body: JSON.stringify({ label }),
      }).then((r) => r.token),
    revoke: (id: string) =>
      request<{ ok: true }>(`/api/integrations/tokens/${id}`, { method: 'DELETE' }),
  },

  /** Per-sender / per-domain mail rules acting on new INBOX mail. */
  rules: {
    list: () => request<{ rules: MailRule[] }>('/api/rules').then((r) => r.rules),
    create: (input: MailRuleInput) =>
      request<{ rule: MailRule }>('/api/rules', {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((r) => r.rule),
    /** Full replace of match + actions; the arrival cut-off is kept. */
    update: (id: string, input: MailRuleInput) =>
      request<{ rule: MailRule }>(`/api/rules/${id}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }).then((r) => r.rule),
    setEnabled: (id: string, enabled: boolean) =>
      request<{ rule: MailRule }>(`/api/rules/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      }).then((r) => r.rule),
    remove: (id: string) => request<{ ok: true }>(`/api/rules/${id}`, { method: 'DELETE' }),
    /** How much existing INBOX mail a rule (saved or not) would change. */
    preview: (input: MailRuleInput) =>
      request<RulePreview>('/api/rules/preview', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    /** One bounded pass over existing INBOX mail; call again while `remaining` > 0. */
    apply: (id: string) => request<RuleApplyResult>(`/api/rules/${id}/apply`, { method: 'POST' }),
  },

  pushKey: () => request<{ publicKey: string | null }>('/api/push/key'),

  pushSubscribe: (sub: PushSubscriptionDto) =>
    request<{ ok: boolean }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    }),

  pushUnsubscribe: (endpoint: string) =>
    request<{ ok: boolean }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  /**
   * Mint a push credential for the Android APK (the WebView has no Push API to subscribe
   * with). The secret is returned once and handed to the native shell, whose foreground
   * service presents it on /api/push/stream — this session is what authorises the mint.
   */
  pushRegisterDevice: () =>
    request<{ token: string }>('/api/push/device', {
      method: 'POST',
      body: JSON.stringify({ platform: 'android' }),
    }),

  pushUnregisterDevice: (token: string) =>
    request<{ ok: boolean }>('/api/push/device/unregister', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
};

/**
 * Backend URL for an attachment's bytes. The backend authenticates by header, so
 * this URL can't be dropped into an <img>/<a> — fetch it with fetchAttachmentBlob,
 * or hand it to a caller that can set the header itself (the Android shell does).
 */
export function attachmentUrl(messageId: string, attId: string): string {
  return `${API_BASE}/api/messages/${messageId}/attachments/${attId}`;
}

/** Fetch attachment bytes as a Blob (sets the auth header via fetch). The caller owns
 * it — build an object URL for display, a File for the Web Share API, or a download. */
export async function fetchAttachmentBlob(messageId: string, attId: string): Promise<Blob> {
  if (!isOnline()) throw new ApiError(0, 'offline');
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(attachmentUrl(messageId, attId), { headers });
  if (!res.ok) throw new ApiError(res.status, 'attachment fetch failed');
  return res.blob();
}

/**
 * Download the cached contacts as a `.vcf` or `.csv` file (auth header → can't be a
 * plain link). Fetches the export, then triggers a browser download via a temp anchor.
 */
export async function downloadContacts(
  format: 'vcf' | 'csv',
  addressbook?: string | null,
): Promise<void> {
  if (!isOnline()) throw new ApiError(0, 'offline');
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const qs = new URLSearchParams();
  if (format === 'csv') qs.set('format', 'csv');
  if (addressbook) qs.set('addressbook', addressbook);
  const q = qs.toString();
  const res = await fetch(`${API_BASE}/api/contacts/cards/export${q ? `?${q}` : ''}`, { headers });
  if (!res.ok) throw new ApiError(res.status, 'contacts export failed');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `contacts-${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
