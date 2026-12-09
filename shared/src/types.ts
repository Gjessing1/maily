/**
 * Types shared between the backend API and the React PWA.
 * Keep these provider-agnostic; provider-specific quirks live in the backend.
 */

/** Upstream mail provider family. Drives capability-dependent behaviour. */
export type Provider = 'gmail' | 'imap';

/** Well-known special-use folder roles (IMAP SPECIAL-USE / Gmail labels). */
export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'junk' | 'custom';

/** A parsed mail address (display name optional). */
export interface EmailAddress {
  name: string | null;
  address: string;
}

/** A connected mail account (credentials are NOT part of this DTO — they live in env). */
export interface AccountDto {
  id: string;
  email: string;
  displayName: string | null;
  provider: Provider;
}

/** A folder/label within an account. */
export interface FolderDto {
  id: string;
  accountId: string;
  path: string;
  name: string;
  role: FolderRole;
  /** Visible unseen messages in the folder (server-side count). Absent on synthetic views. */
  unread?: number;
}

/** Attachment metadata. `downloaded` is false until the bytes are lazily fetched. */
export interface AttachmentDto {
  id: string;
  filename: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  isInline: boolean;
  downloaded: boolean;
}

/** A message as exposed to the client. Body fields may be omitted in list views. */
export interface MessageDto {
  id: string;
  accountId: string;
  threadId: string | null;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  /** Primary To recipients — drives recipient display in outgoing folders (Sent). */
  to: EmailAddress[];
  snippet: string | null;
  sentAt: string | null;
  receivedAt: string | null;
  seen: boolean;
  flagged: boolean;
  /** Detached to local-only: the server copy was removed; this server is its only home. */
  localOnly: boolean;
  folderIds: string[];
  attachments: AttachmentDto[];
}

/** Full message including body — returned by the read-one endpoint (not list views). */
export interface MessageDetailDto extends MessageDto {
  /** This message's own RFC Message-ID header (for setting In-Reply-To on replies). */
  messageId: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  inReplyTo: string | null;
  references: string | null;
  /** Original To/Cc recipients — drives reply-all (empty for older pre-migration mail). */
  to: EmailAddress[];
  cc: EmailAddress[];
  /** Blind recipients, when present on a stored draft. */
  bcc?: EmailAddress[];
  /**
   * What the enrichers extracted, for the reader's passive fact cards. Optional: bodies
   * cached before this field existed have none, and the reader just shows no cards.
   */
  facts?: MessageFactsDto;
}

/** What a message is, billing-wise: a bill to pay (or its reminder), or proof of payment. */
export type BillingKind = 'invoice' | 'receipt';

/**
 * Payment details from an invoice or receipt. Only present when the mail carries at
 * least one checksum-validated identifier (KID, account or IBAN); an amount alone is
 * too common (any "kr" in a newsletter) to call a message a bill.
 */
export interface PaymentDetailsDto {
  /** KID payment references, digits only (MOD-10 or MOD-11 validated). */
  kids: string[];
  /** Norwegian account numbers, formatted dddd.dd.ddddd (MOD-11 validated). */
  accounts: string[];
  /** IBANs, uppercase without spaces (MOD-97 validated). */
  ibans: string[];
  amount: { value: number; currency: string } | null;
  /** Labelled due date, YYYY-MM-DD. */
  dueDate: string | null;
}

/** One parcel shipment found in a shipping notice. */
export interface ShipmentDto {
  carrier: string;
  trackingNumber: string;
  trackingUrl: string | null;
  /** ISO 8601 estimated delivery, when the sender supplied one. */
  estimatedDelivery: string | null;
}

/** An attachment that is the invoice or receipt document itself. */
export interface BillingDocumentDto {
  attachmentId: string;
  kind: BillingKind;
}

/** A billing document attachment as the export feed describes it. */
export interface BillingExportDocumentDto {
  attachmentId: string;
  kind: BillingKind;
  filename: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
}

/**
 * One invoice or receipt in the billing export feed (`GET /api/export/billing`), the
 * read-only contract another app on the host (Moneta) imports from. Payment facts are
 * the enricher's raw lists for either kind; a receipt's KID is history, and the
 * consumer decides what to show.
 */
export interface BillingExportItemDto {
  messageId: string;
  accountId: string;
  kind: BillingKind;
  subject: string | null;
  from: EmailAddress | null;
  /** ISO 8601 UTC, or null when the server gave no date. */
  receivedAt: string | null;
  /** ISO 8601 UTC: when maily last (re)classified the message. */
  classifiedAt: string;
  /** True when the message is in maily's Trash. Consumers should omit it from active archives. */
  trashed: boolean;
  /** Fetch bytes from `GET /api/messages/:messageId/attachments/:attachmentId`. */
  documents: BillingExportDocumentDto[];
  kids: string[];
  accounts: string[];
  ibans: string[];
  amount: { value: number; currency: string } | null;
  /** YYYY-MM-DD. */
  dueDate: string | null;
}

/** One page of the billing export feed. */
export interface BillingExportPageDto {
  items: BillingExportItemDto[];
  /**
   * Pass back as `after` to continue. It only moves forward, and it repeats the one
   * sent when nothing new has settled; null only while the feed has never had an item.
   */
  cursor: string | null;
  /** True when another page is ready right now. */
  hasMore: boolean;
}

/** Enricher-extracted facts about one message, as the reader shows them. */
export interface MessageFactsDto {
  /**
   * What the message is, billing-wise, or null. Optional: facts cached before it
   * existed have neither this nor `documents`.
   */
  billing?: BillingKind | null;
  /** Attachments that are the invoice/receipt document (by name, or a bill's sole PDF). */
  documents?: BillingDocumentDto[];
  /** Payment details — only for an invoice with a validated identifier, never a receipt. */
  payment: PaymentDetailsDto | null;
  shipments: ShipmentDto[];
}

/** Reference to an existing stored attachment, re-sent by the backend (e.g. on forward). */
export interface AttachmentRef {
  messageId: string;
  attachmentId: string;
}

/** A freshly uploaded outbound attachment, staged on the backend before sending. */
export interface UploadDto {
  uploadId: string;
  filename: string;
  mimeType: string | null;
  sizeBytes: number;
  /** Composer-only metadata for an image placed inside the editable body. */
  isInline?: boolean;
  /** CID used by the outgoing HTML and MIME part when `isInline` is true. */
  contentId?: string;
}

/** Reference to a staged upload, attached to an outgoing message by `uploadId`. */
export interface UploadRef {
  uploadId: string;
  filename: string;
  mimeType?: string | null;
  /** Attach as a related inline MIME part rather than a regular attachment. */
  isInline?: boolean;
  /** Content-ID referenced by an HTML `cid:` image URL. */
  contentId?: string;
}

/** Outgoing message composed by the client and sent via the backend (SMTP). */
export interface SendMessageRequest {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  html?: string;
  /** Message-ID being replied to (sets In-Reply-To/References for threading). */
  inReplyTo?: string | null;
  references?: string | null;
  /**
   * Scheduled "send later" time (epoch ms). When set, the backend queues the send to fire at
   * this time. When absent, the send is queued with the configured undo-send window (and fires
   * once that elapses), so even an immediate send is cancelable. Either way it commits
   * server-side, independent of whether the PWA stays open.
   */
  sendAt?: number | null;
  /** Existing attachments to re-attach (forward): backend resolves bytes from cache/IMAP. */
  attachments?: AttachmentRef[];
  /** Freshly uploaded files (composer): backend resolves bytes from the uploads staging dir. */
  uploads?: UploadRef[];
  /**
   * The internal id of a saved draft this message supersedes. When sending an
   * edited draft, the backend removes that draft copy from \Drafts after a
   * successful send so it doesn't linger. Ignored when absent.
   */
  replaceDraftId?: string | null;
}

/**
 * Save (or update) a draft: same shape as a send, minus the SMTP step. The backend
 * APPENDs the composed MIME to the account's \Drafts mailbox, so drafts
 * sync across devices instead of living only in the composer. `replaceDraftId` swaps
 * a previously-saved copy (edit-in-place) rather than accumulating duplicates.
 */
export type SaveDraftRequest = SendMessageRequest;

/** Result of saving a draft. */
export interface SaveDraftResult {
  /** RFC Message-ID of the appended draft. */
  messageId: string;
  /** False when the account has no \Drafts mailbox to APPEND into. */
  savedToDrafts: boolean;
}

/** A contact from the cached CardDAV addressbook — drives compose autocomplete. */
export interface ContactDto {
  name: string | null;
  email: string;
}

/** A labelled value (phone/website) — the optional label is Home/Work/Cell/etc. */
export interface TypedValueDto {
  type: string | null;
  value: string;
}

/** A structured postal address (vCard ADR); PO-box/extended slots are not modelled. */
export interface ContactAddressDto {
  type: string | null;
  street: string;
  locality: string;
  region: string;
  postalCode: string;
  country: string;
}

/** A whole CardDAV card (one vCard) as listed/edited in the Contacts manager. */
export interface ContactCardDto {
  /** vCard UID — stable identity used to update/delete the card. */
  uid: string;
  /** Formatted display name (vCard FN). */
  name: string | null;
  /** All email addresses on the card, in card order. */
  emails: string[];
  /** Href of the address book this card lives in (null for pre-sync/legacy rows). */
  addressbook: string | null;
  /** That book's display name, so a card can say where it lives without a second fetch. */
  addressbookName: string | null;
  /** Rich fields, parsed from the card's raw vCard. */
  nickname: string | null;
  /** Company / organisation (first ORG component). */
  org: string | null;
  /** Job title / role (vCard TITLE). */
  title: string | null;
  phones: TypedValueDto[];
  urls: TypedValueDto[];
  addresses: ContactAddressDto[];
  /** Birthday, as stored (ISO `YYYY-MM-DD` or a free-form vCard date). */
  birthday: string | null;
  note: string | null;
  categories: string[];
  /** Renderable avatar source (data: URI or external URL) parsed from PHOTO, if any. */
  photo: string | null;
}

/** Read-only mail-derived activity for one CardDAV contact. */
export interface ContactEmailIntelligenceDto {
  /** Every distinct live message directly exchanged with one of the card's addresses. */
  messageCount: number;
  /** Distinct provider/account-scoped threads; unthreaded messages each count once. */
  conversationCount: number;
  firstCommunicationAt: string | null;
  lastReceivedAt: string | null;
  lastSentAt: string | null;
  /** Newest-first communication history, deliberately bounded for a fast detail view. */
  timeline: ContactCommunicationDto[];
  /** Newest non-inline files exchanged with the contact, lazily downloadable as usual. */
  recentAttachments: ContactAttachmentActivityDto[];
}

/** One message in a contact's newest-first communication timeline. */
export interface ContactCommunicationDto {
  messageId: string;
  accountId: string;
  threadId: string | null;
  subject: string | null;
  snippet: string | null;
  occurredAt: string | null;
  direction: 'received' | 'sent';
  attachmentCount: number;
}

/** Attachment metadata plus the message context needed by the contact detail screen. */
export interface ContactAttachmentActivityDto {
  messageId: string;
  subject: string | null;
  occurredAt: string | null;
  direction: 'received' | 'sent';
  attachment: AttachmentDto;
}

/**
 * Create/update payload for a contact card (UID assigned server-side on create).
 * The rich fields are optional so a minimal name+emails payload still works; omitted
 * fields are treated as empty. PHOTO and unmodelled properties are preserved server-side.
 */
export interface ContactCardInput {
  name: string | null;
  emails: string[];
  /** Target address book href on create; omitted/null uses the configured default. */
  addressbook?: string | null;
  nickname?: string | null;
  org?: string | null;
  title?: string | null;
  phones?: TypedValueDto[];
  urls?: TypedValueDto[];
  addresses?: ContactAddressDto[];
  birthday?: string | null;
  note?: string | null;
  categories?: string[];
  /**
   * Profile photo: a `data:` URI (set/replace) or an `https:` URL, `null` to remove the
   * existing PHOTO, or omitted/`undefined` to leave whatever the card already has untouched
   * (other unmodelled properties are always preserved server-side regardless).
   */
  photo?: string | null;
}

/**
 * A cluster of cards that look like the same person. Purely descriptive —
 * the UI flags it and offers a merge; nothing is merged or queued automatically.
 */
export interface ContactDuplicateGroupDto {
  /** Stable id for the cluster (its member keys, sorted and joined) — a React key. */
  id: string;
  /** Addresses carried by more than one card in the cluster (lowercased). */
  sharedEmails: string[];
  /** Display name shared by every card in the cluster, or null when only addresses match. */
  sharedName: string | null;
  /** The clustered cards, fullest first, so the UI can default that one as the survivor. */
  cards: ContactCardDto[];
}

/** Merge request: fold `others` into `primary`, then delete them. */
export interface ContactMergeInput {
  /** Key of the card that survives and receives the union of every field. */
  primary: string;
  /** Keys of the cards folded in and deleted afterwards. */
  others: string[];
}

/** Outcome of a merge: the surviving card, and how many cards were folded into it. */
export interface ContactMergeResult {
  card: ContactCardDto;
  /** Cards successfully folded in and deleted. */
  merged: number;
  /**
   * Cards folded into the survivor whose own deletion failed — their data is safe in the
   * survivor, but the stale card is still on the server and will resurface as a duplicate.
   */
  undeleted: string[];
}

/** Outcome of a vCard import: how many cards were created vs. skipped. */
export interface ContactImportResult {
  /** New cards successfully PUT to the address book. */
  imported: number;
  /**
   * Existing cards that shared an email with an imported entry and gained new data from
   * it (field union — nothing on the existing card is removed).
   */
  merged: number;
  /**
   * Imported entries with nothing new: already fully present on an existing card, or a
   * repeat of an earlier row in the same file (folded into it). Nothing is written.
   */
  unchanged: number;
  /** Entries skipped (no email / unparseable / write failed). */
  skipped: number;
}

/** One discovered CardDAV address book (collection). */
export interface AddressbookDto {
  /** Collection href — the stable id used to target/filter a book. */
  href: string;
  /** Human-readable book name (CardDAV displayname, or the last path segment). */
  displayName: string;
}

/** Discovered books + which are active (synced/in use) and the default create target. */
export interface AddressbookSettingsDto {
  books: AddressbookDto[];
  /** Hrefs of the books currently synced into the contacts cache. */
  active: string[];
  /** Href of the book new contacts are created in, or null when none. */
  default: string | null;
}

/** One discovered CalDAV calendar (collection). */
export interface CalendarDto {
  /** Collection href — the stable id used to target a calendar. */
  href: string;
  /** Human-readable calendar name (CalDAV displayname, or the last path segment). */
  displayName: string;
}

/** Discovered calendars + the default target for new events. */
export interface CalendarSettingsDto {
  calendars: CalendarDto[];
  /** Href of the calendar new events land in, or null when none discovered. */
  default: string | null;
}

/**
 * A suggested calendar event extracted from a message — pre-fill for the
 * "Add to calendar" form. VEVENT-shaped (one representation, ARCHITECTURE §14).
 */
export interface EventDraftDto {
  summary: string;
  /** ISO 8601: date-only = all-day; trailing Z/offset = zoned; bare = floating. */
  start: string | null;
  end: string | null;
  location: string | null;
  description: string | null;
  /** What produced the suggestion (invite/travel enricher, or the bare message). */
  source: 'invite' | 'flight' | 'lodging' | 'event' | 'message';
}

/** User-confirmed event to write to the calendar (CalDAV PUT). */
export interface CalendarEventInput {
  /** Target calendar href; the server default when omitted. */
  calendar?: string | null;
  summary: string;
  /** ISO 8601 — date-only for all-day, else a (floating) local date-time. */
  start: string;
  end?: string | null;
  location?: string | null;
  description?: string | null;
}

/** Per-folder cached sync state for the Settings → Sync view. */
export interface FolderSyncStatusDto {
  id: string;
  name: string;
  role: string;
  /** Non-tombstoned messages cached locally for this folder. */
  cached: number;
  /** Whether the folder has completed at least one sync pass (uid_validity set). */
  synced: boolean;
}

/** Per-account sync status (connection + last activity + folder counts). */
export interface AccountSyncStatusDto {
  accountId: string;
  email: string;
  provider: string;
  /** Live IMAP IDLE connection currently up. */
  connected: boolean;
  /** Epoch ms of the last completed resync pass, or null if none yet this run. */
  lastSyncAt: number | null;
  /**
   * Estimated bytes of synced content for this account: stored message bodies plus
   * attachments actually downloaded to disk. A cheap estimate for Settings → Sync
   * (the raw .eml archive isn't counted — it has no stored size).
   */
  contentBytes: number;
  folders: FolderSyncStatusDto[];
}

/** Non-secret server configuration surfaced to the client (Settings). */
export interface ServerConfigDto {
  /** Backend `MAILY_CACHE_WINDOW_DAYS`: days of mail synced into the local SQLite cache. */
  cacheWindowDays: number;
  /**
   * Short git SHA the backend image was built from (`GIT_SHA` build-arg; 'dev' locally).
   * Settings → About compares it against the bundle's baked-in `__BUILD_ID__` to prove
   * whether the service worker is serving the current build or a stale one.
   */
  buildId: string;
  /** Backend `TERMATE_URL` origin: the reader's "Ask Claude" panel frames it. Null hides it. */
  termateUrl: string | null;
}

/**
 * Settings the server acts on, as opposed to the client-owned UI prefs. Validated by the server
 * on write (`PATCH /api/settings/server`, a partial update). An empty keyword list means "use the
 * built-in words", so saving an empty list can never switch a cleanup gate off.
 */
export interface ServerSettings {
  /** The cleanup hard gate: mail whose body carries one of these is never offered for cleanup. */
  cleanupProtectedKeywords: string[];
  /** Markers that put mail in the newsletters slice. */
  cleanupNewsletterKeywords: string[];
  /** Markers that spare an old message from the cold-storage slice. */
  cleanupColdKeepKeywords: string[];
  /** Seconds a send is held, cancelable, before it goes out; 0 sends immediately. */
  undoSendSeconds: number;
}

/** Row counts for one slice of the enrichment ledger (Settings → Enrichment). */
export interface EnrichmentCounts {
  /** All ledger rows in this slice (done + pending + failed + dead). */
  total: number;
  /** Successfully enriched rows (status `ok`). */
  done: number;
  /** Rows never attempted yet (status `pending`). */
  pending: number;
  /** Rows that errored and are awaiting a backoff retry (status `failed`). */
  failed: number;
  /** Rows that exhausted retries and were parked (status `dead`). */
  dead: number;
}

/**
 * The item the worker is generating right now. Only LLM (Ollama) enrichment takes
 * multiple seconds, so it's the only work surfaced as "current"; cheap deterministic
 * enrichers finish sub-millisecond. Ephemeral (lost on restart) — a live signal, not state.
 */
export interface CurrentEnrichmentDto {
  /** Enricher name running now (e.g. `summary`). */
  enricher: string;
  /** Subject of the message being enriched, best-effort label for the UI. */
  subject: string | null;
  /** Epoch ms this item started generating. */
  since: number;
}

/** Enrichment-pipeline progress for Settings (shown alongside Sync stats). */
export interface EnrichmentStatusDto {
  /** True when the LLM (Ollama) enricher is configured and registered. */
  llmEnabled: boolean;
  /** Configured Ollama model id when `llmEnabled`, else null. */
  model: string | null;
  /** Counts across every enricher (cheap + LLM). */
  overall: EnrichmentCounts;
  /** Counts for LLM-cost enrichers only — the slow Ollama backlog the user cares about. */
  llm: EnrichmentCounts;
  /** What's generating right now, or null when idle. */
  current: CurrentEnrichmentDto | null;
}

/**
 * One row of a cleanup slice — a sender with its preview impact (Cleanup
 * Dashboard). Grouping by sender is what lets a preset say "delete N from
 * <sender>, free X" before any execution.
 */
export interface CleanupGroupDto {
  /**
   * The sender key (lowercased): the sender's domain, except freemail/consumer providers
   * (gmail, hotmail, …) which key by full address — one "gmail.com" bucket would lump
   * thousands of unrelated people into a single fake sender. '(unknown)' when the
   * address has no domain. Round-trips as the `domain` scope on drill-down and execute.
   */
  domain: string;
  messageCount: number;
  /** Estimated bytes: parsed body (text+html) + attachment sizes. */
  bytes: number;
  /** Oldest / newest message in the group (ISO), null if unknown. */
  oldestAt: string | null;
  newestAt: string | null;
}

/**
 * A deterministic cleanup slice with its preview impact (count + estimated storage),
 * grouped by sender key. Read-only analytics — the destructive execution path is
 * separate. `groups` is capped to the worst offenders; `truncated` flags more below.
 */
export interface CleanupSliceDto {
  /** Slice id: 'storage' | 'cold-storage' | 'large' | 'newsletters'. */
  slice: string;
  groups: CleanupGroupDto[];
  totalMessages: number;
  totalBytes: number;
  truncated: boolean;
}

/**
 * One message inside a cleanup slice — the drill-down unit. Lets the
 * user inspect exactly what a slice/sender would trash before confirming; `id` deep-links
 * to the reader (the internal UUID, never the IMAP UID — see CLAUDE.md gotchas).
 */
export interface CleanupMessageDto {
  id: string;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  /** Received timestamp (ISO), or null if unknown. */
  receivedAt: string | null;
  /** Estimated bytes (same per-message estimate as the slice totals). */
  bytes: number;
}

/**
 * Drill-down of a delete-eligible slice to individual messages, optionally scoped to one
 * sender key. Re-runs the SAME safety + slice predicates as the preview/execute paths,
 * so what's listed is exactly what would be trashed. `messages` is capped at `limit`;
 * `truncated` flags that `total` exceeds what's returned.
 */
export interface CleanupMessagesDto {
  slice: string;
  /** Sender key this drill-down is scoped to, or null for the whole slice. */
  domain: string | null;
  messages: CleanupMessageDto[];
  /** Total matching messages (before the `limit` cap). */
  total: number;
  /** Estimated bytes of ALL matching messages (not just the returned page). */
  totalBytes: number;
  truncated: boolean;
}

/** Cleanup Dashboard headline figures. */
export interface CleanupSummaryDto {
  totalMessages: number;
  totalBytes: number;
  /** Messages caught by the HARD safety filter (protected from any cleanup). */
  protectedMessages: number;
  /** Messages cleanup has moved to Trash so far (the "freed so far" tally). */
  trashedMessages: number;
  /** Estimated bytes those trashed messages were occupying. */
  trashedBytes: number;
  /** Messages the user has manually guarded (cleanup_keep) — excluded from every slice. */
  keptMessages: number;
}

/**
 * The manually-guarded messages (cleanup_keep set), newest first — the list behind the
 * Cleanup screen's "Guarded mail" section, so a message guarded by mistake can be released.
 */
export interface CleanupKeptDto {
  messages: CleanupMessageDto[];
  /** Total guarded messages (before the page `limit`). */
  total: number;
  truncated: boolean;
}

/**
 * The whole Cleanup Dashboard in one response: headline summary, trash-queue progress and
 * the first page of every slice. One round-trip instead of seven; repeated reads reuse the
 * backend's data-versioned memo until an underlying row changes.
 */
export interface CleanupDashboardDto {
  summary: CleanupSummaryDto;
  queue: CleanupQueueStatusDto;
  storage: CleanupSliceDto;
  coldStorage: CleanupSliceDto;
  large: CleanupSliceDto;
  newsletters: CleanupSliceDto;
}

/**
 * Execute a delete-eligible cleanup slice. The server always re-resolves
 * the slice and re-applies the HARD safety gate at execution time, then **intersects** that
 * eligible set with whatever scope the client sends — so a forged/stale/protected id can never
 * be trashed (it simply isn't in the eligible set). Scope precedence: `messageIds` (explicit
 * selection) and/or `domain`/`domains` (one or many senders) narrow the set; `excludeDomains`
 * spares senders from the whole-slice "Clean all" path. Sending none of them targets the entire
 * slice — EXCEPT the unguarded `storage` audit, which has no safety gate, so the server requires
 * a positive scope (`domain`/`domains`/`messageIds`) and refuses an unscoped storage run.
 *
 * `storage` is the unguarded query tool: its execute path honours the per-message Keep flag but
 * deliberately SKIPS the HARD safety gate (financial/legal/medical) — what the audit shows (minus
 * Keep-flagged mail) is what gets trashed. Still recoverable from Trash (never expunged).
 */
export interface CleanupExecuteRequest {
  slice: 'storage' | 'cold-storage' | 'large' | 'newsletters';
  /** Cold-storage age threshold (years); ignored for other slices. */
  years?: number;
  /** Large-message size threshold (MB); ignored for other slices. */
  minMb?: number;
  /** Explicit message selection — only these ids (∩ the eligible set) are trashed. */
  messageIds?: string[];
  /** Restrict to a single sender key (lowercased) — "trash all from this sender". */
  domain?: string;
  /** Restrict to several sender keys (lowercased) — the storage multi-select "trash these senders". */
  domains?: string[];
  /** Sender keys to spare from a whole-slice run (lowercased). */
  excludeDomains?: string[];
  /** Message ids to spare — the "select all, uncheck a few" drill-down path. */
  excludeMessageIds?: string[];
}

/** Result of queuing a cleanup execution — how many messages were enqueued for trashing. */
export interface CleanupExecuteResultDto {
  slice: string;
  queued: number;
}

/**
 * Set/clear the per-message "preserve from cleanup" flag (migration 0019). A preserved message
 * is excluded from every delete-eligible slice — the user's per-message counterpart of the HARD
 * keyword safety gate, for mail the heuristics can't recognise as worth keeping.
 */
export interface CleanupKeepRequest {
  messageIds: string[];
  /** true ⇒ preserve (exclude from cleanup); false ⇒ release back into the slices. */
  keep: boolean;
}

/** Result of a preserve-from-cleanup toggle — how many message rows changed. */
export interface CleanupKeepResultDto {
  updated: number;
}

/** Trash-queue progress for the dashboard. `failed` = rows that exhausted their retries. */
export interface CleanupQueueStatusDto {
  pending: number;
  failed: number;
  done: number;
}

/** A browser Web Push subscription, registered by the PWA for background notifications. */
export interface PushSubscriptionDto {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Lightweight signals pushed over Socket.io (never heavy payloads — see ARCHITECTURE §3). */
export type SocketSignal =
  | { type: 'mail:new'; accountId: string; messageId: string }
  | { type: 'mail:flags'; accountId: string; messageId: string; seen: boolean; flagged: boolean }
  | { type: 'mail:deleted'; accountId: string; messageId: string }
  | { type: 'mail:archived'; accountId: string; messageId: string }
  /**
   * Moved into another role folder (Report spam → junk, Not spam → inbox). Clients drop it
   * from whatever list showed it, and re-pull it when it lands in the inbox.
   */
  | { type: 'mail:moved'; accountId: string; messageId: string; role: FolderRole }
  // Outbox lifecycle (src/outbox): a deferred delete/archive was canceled (undo) and the
  // message should reappear; or a queued send committed / failed server-side.
  | { type: 'mail:restored'; accountId: string; messageId: string }
  | { type: 'mail:sent'; accountId: string; outboxId: string; messageId: string }
  | { type: 'mail:send-failed'; accountId: string; outboxId: string; error: string }
  /**
   * A mailbox change never reached the provider (retries exhausted). Its local effect has
   * already been taken back — `mail:restored` / `mail:flags` carry that — so this only tells
   * the user why their change came undone.
   */
  | {
      type: 'mail:action-failed';
      accountId: string;
      action: MailboxAction;
      count: number;
      error: string;
    }
  /**
   * A folder's contents changed during a sync pass (messages inserted, re-sighted or
   * expunged) with no per-message signal of its own — the non-INBOX cron path, where
   * mail lands in Drafts/Sent/Trash/… without `mail:new`. Foreground clients refetch
   * the view they're showing; server-side read correctness does not depend on this signal.
   * Deliberately NOT a push trigger: background notifications stay INBOX-only (ARCHITECTURE §9).
   */
  | { type: 'mail:folder'; accountId: string; folderId: string }
  | { type: 'sync:progress'; accountId: string; done: number; total: number }
  /** Prefs or server settings were saved, possibly on another device; clients re-read them. */
  | { type: 'settings:changed' };

/** The kind of action queued in the server-side outbox. */
export type OutboxKind = 'send' | 'delete' | 'archive' | 'move' | 'flags';

/** A user change to mailbox state that the server pushes to the provider. */
export type MailboxAction = 'delete' | 'archive' | 'move' | 'flags' | 'cleanup';

/** Role folders a message can be moved into with `POST /api/messages/:id/move`. */
export type MoveTargetRole = 'junk' | 'inbox';

/** What a mail rule matches: one sender address exactly, or a domain and its subdomains. */
export type RuleMatchKind = 'sender' | 'domain';

/** Where a mail rule moves a matching message. Blocking a sender is a `spam` rule. */
export type RuleMove = 'spam' | 'archive' | 'trash';

/**
 * A per-sender / per-domain rule acting on new INBOX mail (`/api/rules`). The actions are
 * independent. When rules conflict, a sender rule's `move` beats a domain rule's, and the
 * read/star flags are OR-ed across every matching rule. `protect` is different: it is not an
 * ingest action but a cleanup gate over ALL the match's mail, old and new.
 */
export interface MailRule {
  id: string;
  /** Null = every account. */
  accountId: string | null;
  matchKind: RuleMatchKind;
  /** Lowercased address, or a bare domain. */
  matchValue: string;
  move: RuleMove | null;
  markRead: boolean;
  star: boolean;
  /** Shield all mail from this match from cleanup (whole-sender Keep). */
  protect: boolean;
  enabled: boolean;
  hits: number;
  lastHitAt: number | null;
  /** Epoch ms. The rule acts only on mail received from this point on. */
  createdAt: number;
}

/** Create/replace body for `POST /api/rules` and `PUT /api/rules/:id`. */
export interface MailRuleInput {
  accountId?: string | null;
  matchKind: RuleMatchKind;
  matchValue: string;
  move?: RuleMove | null;
  markRead?: boolean;
  star?: boolean;
  protect?: boolean;
  enabled?: boolean;
}

/** `POST /api/rules/preview`: how much existing INBOX mail a match would touch. */
export interface RulePreview {
  count: number;
  /** A few of the newest matches, so the user can see what the count means. */
  sample: { id: string; fromAddress: string | null; subject: string | null; receivedAt: number }[];
  /** With `protect`: how much live mail (any folder) the rule shields from cleanup. */
  protectedCount: number;
}

/** `POST /api/rules/:id/apply`: one bounded pass over existing INBOX mail. */
export interface RuleApplyResult {
  applied: number;
  /** Matching INBOX mail left for another pass (the call is bounded). */
  remaining: number;
}

/** A pending/queued outbox row, surfaced to the client (e.g. the Scheduled/Outbox view). */
export interface OutboxEntry {
  id: string;
  accountId: string;
  kind: OutboxKind;
  /** Epoch ms when the action is allowed to execute (undo window end, or scheduled time). */
  dueAt: number;
  status: 'pending' | 'sending' | 'done' | 'canceled' | 'dead';
  /** Send-only summary so the list can render without re-fetching the payload. */
  subject?: string | null;
  to?: string[];
  cc?: string[];
  bcc?: string[];
}

/** Server response to POST /send: the action is queued, not sent yet (undo window / schedule). */
export interface QueuedSendResult {
  outboxId: string;
  /** Epoch ms when the send will actually fire unless canceled first. */
  dueAt: number;
}

// --- Detach to local (delete from the provider, keep the full copy on this server) ---

/** Which mail a detach run targets. */
export type DetachScope =
  /** Every live message on the account. */
  | 'all'
  /** Older than `cutoffMs` (received strictly before it). */
  | 'cutoff'
  /** Received within [`fromMs`, `toMs`) — a single day or an interval; either bound may be omitted to leave that side open. */
  | 'range';

export interface DetachRequest {
  accountId: string;
  scope: DetachScope;
  /** Epoch ms; required when scope === 'cutoff' — only mail received before this is detached. */
  cutoffMs?: number;
  /** Epoch ms inclusive lower bound (scope === 'range'); omit to leave the start open. */
  fromMs?: number;
  /** Epoch ms exclusive upper bound (scope === 'range'); omit to leave the end open. */
  toMs?: number;
}

/** Dry-run preview: what a real run with the same request would do. Mutates nothing. */
export interface DetachPreviewDto {
  accountId: string;
  scope: DetachScope;
  cutoffMs?: number;
  fromMs?: number;
  toMs?: number;
  /** Candidates in scope (live, not already detached). */
  total: number;
  /** Have a local `.eml` on disk → safe to delete from the server. */
  safe: number;
  /** No local source → would be SKIPPED (deleting them would lose their attachments). */
  unsafe: number;
  /** Estimated on-disk bytes of the safe set's archived `.eml`s. */
  estimatedBytes: number;
  /** ISO bounds of the safe set (null when empty). */
  oldest: string | null;
  newest: string | null;
  /** A few unsafe subjects so the user can see what would be skipped. */
  unsafeSamples: string[];
}

/** Live status of the (single, server-wide) detach job. */
export interface DetachStatusDto {
  state: 'idle' | 'running' | 'done' | 'error';
  accountId: string | null;
  total: number;
  processed: number;
  detached: number;
  skippedUnsafe: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

/**
 * A bearer token another app's agent uses to read and send mail (Settings → Privacy &
 * security → Assistant access). The token itself appears only in the create response.
 */
export interface IntegrationTokenDto {
  id: string;
  label: string;
  /** What the token opens. Only 'mail' today: read, search and send. */
  scope: 'mail';
  createdAt: number;
  lastUsedAt: number | null;
}

export interface CreatedIntegrationTokenDto extends IntegrationTokenDto {
  /** The plaintext token, returned this once and never stored. */
  token: string;
}
