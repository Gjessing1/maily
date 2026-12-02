import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { AttachmentRef, SaveDraftRequest, SendMessageRequest, UploadDto } from '@maily/shared';
import { api } from '../api/client';
import { deleteDraft, getDraft, saveDraft } from '../db/cache';
import { useAccounts } from '../state/data';
import { getPrefs, usePrefs } from '../state/prefs';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { runBackHandler, useBackHandler } from '../state/backButton';
import { armWebBackGuard, webBackSteps } from '../state/webBack';
import { composeLinkPrefill } from '../state/replyPrefill';
import { GUTTER, READING_COLUMN } from '../ui/layout';
import { RecipientInput } from '../components/RecipientInput';
import { RichTextEditor, type InlineImage } from '../components/RichTextEditor';
import { Spinner } from '../ui/Spinner';
import { editorHtmlForWire, htmlToPlainText, plainTextToHtml } from '../ui/htmlText';
import {
  BackIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  NewWindowIcon,
  PaperclipIcon,
  SendIcon,
} from '../ui/icons';
import {
  claimPopoutName,
  closePopout,
  isPopout,
  openPopout,
  postToWindows,
  putHandoff,
  takeHandoff,
  usePopoutCapable,
} from '../ui/popout';
import { showNotice, stageSend } from '../state/undo';

/** Human-readable label for a scheduled-send time (confirmation notice). */
function formatSchedule(ms: number): string {
  return new Date(ms).toLocaleString([], {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  });
}

/** `datetime-local` value (local time, no tz suffix) for a Date — used to seed the picker. */
function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** sessionStorage key holding the id of the compose draft in progress (for reload restore). */
const ACTIVE_DRAFT_KEY = 'maily.activeDraft';

const ADDRESS_ROW = 'flex items-start gap-3 border-b border-border/65 px-4 py-1.5';
const FIELD_LABEL = 'flex min-h-8 w-12 shrink-0 items-center text-sm text-muted';
const FIELD_INPUT = 'min-h-8 min-w-0 flex-1 bg-transparent text-base outline-none md:text-[15px]';

function AttachmentChip({ filename, onRemove }: { filename: string; onRemove: () => void }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface-2 pl-2.5 pr-0.5 text-xs">
      <PaperclipIcon className="size-3.5 shrink-0 text-muted" />
      <span className="truncate" title={filename}>
        {filename}
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-3 active:text-fg"
        aria-label={`Remove attachment ${filename}`}
      >
        <CloseIcon className="size-3.5" />
      </button>
    </span>
  );
}

/** A forwarded attachment carried into compose: the send ref plus a name for display. */
export interface ComposeAttachment extends AttachmentRef {
  filename: string | null;
}

/** Prefill passed via router state (e.g. from the Reader's reply/forward actions). */
export interface ComposePrefill {
  accountId?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body?: string;
  /**
   * The quoted reply/forward history as HTML (a `blockquote.gmail_quote`), used in
   * place of `body` when seeding the editor. `body` stays as the plain-text form.
   */
  quoteHtml?: string;
  /** Raw HTML to seed the editor verbatim (used when editing an existing draft). */
  bodyHtml?: string;
  inReplyTo?: string | null;
  references?: string | null;
  attachments?: ComposeAttachment[];
  /** Internal id of the \Drafts message being edited; removed on save/send. */
  sourceDraftId?: string;
  /** Files already staged server-side — carried when a compose is detached into its own window. */
  uploads?: UploadDto[];
}

function parseAddrs(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Extract the bare address from a `Name <email>` token (autocomplete inserts these). */
function addrEmail(token: string): string {
  const m = /<([^>]+)>/.exec(token);
  return (m?.[1] ?? token).trim();
}

/** Pragmatic address shape check — catches typos, not a full RFC 5322 validation. */
function isValidEmail(addr: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addrEmail(addr));
}

/** Local preview URL for an image while the matching upload is staged server-side. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

/**
 * Compose the editor's starting HTML from a prefill: the user's typing line, the
 * signature (when enabled), then the quoted reply/forward history. The quote comes
 * in as real HTML (`quoteHtml` — a `blockquote.gmail_quote`, as Gmail emits) so the
 * sent message shows a grey quote bar rather than literal `>` characters; the `>`
 * prefixes are re-derived for the text/plain part by `htmlToPlainText`.
 */
function buildInitialHtml(prefill: ComposePrefill, signature: string): string {
  // Editing an existing draft: seed the editor with its exact HTML — no signature
  // injection or re-quoting, the draft already holds whatever the user wrote.
  if (prefill.bodyHtml != null) return prefill.bodyHtml;
  if (!signature && !prefill.quoteHtml && !prefill.body?.trim()) return '';
  const blocks = ['<div><br></div>'];
  if (signature) blocks.push(`<div>-- </div><div>${plainTextToHtml(signature)}</div>`);
  if (prefill.quoteHtml) blocks.push('<div><br></div>', prefill.quoteHtml);
  else if (prefill.body?.trim()) blocks.push(`<div>${plainTextToHtml(prefill.body)}</div>`);
  return blocks.join('');
}

export function Compose() {
  const navigate = useNavigate();
  // `fresh` marks a brand-new compose navigation (reply/forward/new). A reload of an
  // in-progress compose loses it (we clear it after consuming), so we restore the
  // autosaved draft instead — see the effects below.
  const routerState = useLocation().state as (ComposePrefill & { fresh?: boolean }) | null;
  // A detached composer can't receive router state through `window.open`, so its prefill
  // is parked in localStorage and picked up here (once) via `?handoff=`. The `fresh` effect
  // below re-parks it in history state, so reloading the popout still restores it.
  const [searchParams] = useSearchParams();
  const [handoff] = useState(() => takeHandoff<ComposePrefill>(searchParams.get('handoff')));
  // Opened from outside the app (a `mailto:` link, the share sheet): the prefill rides
  // in the URL. Like the handoff it is consumed once — the `fresh` effect's rewrite
  // drops the query and parks the prefill in history state.
  const [linked] = useState(() => composeLinkPrefill(searchParams));
  const external = handoff ?? linked;
  const stateObj = external ? { ...external, fresh: true } : routerState;
  const isFresh = Boolean(stateObj?.fresh);
  const prefill = stateObj ?? {};
  // Detached-window affordance: desktop only, and hidden inside a popout (already detached).
  const popout = isPopout();
  const canPopout = usePopoutCapable() && !popout;
  // Set once the composer is intentionally leaving (sent/saved/discarded/detached) so the
  // unsaved-work guard below doesn't challenge our own close.
  const leaving = useRef(false);
  /** Leave the composer: back to where we came from, or close the detached window. */
  function leave() {
    leaving.current = true;
    if (popout) return closePopout();
    // Past the web Back guard's extra entry too, when it is on top (state/webBack).
    const steps = webBackSteps();
    const first = (window.history.state as { idx?: number } | null)?.idx === 0;
    if (!first) return void navigate(-steps);
    // The composer is the first screen of this session (opened by a `mailto:` link or
    // the share sheet), so there is nothing to go back to: land on the inbox instead,
    // in the composer's own entry so Back does not reopen it.
    if (steps > 1) {
      window.addEventListener('popstate', () => navigate('/', { replace: true }), { once: true });
      window.history.go(1 - steps);
    } else navigate('/', { replace: true });
  }
  const accounts = useAccounts();
  const { signature, signatureEnabled } = usePrefs();

  // Stable draft id for this compose session: a fresh navigation mints a new one;
  // a reload reuses the one parked in sessionStorage so the draft can be restored.
  const [draftId] = useState(() => {
    const existing = sessionStorage.getItem(ACTIVE_DRAFT_KEY);
    if (isFresh || !existing) {
      const id = crypto.randomUUID();
      sessionStorage.setItem(ACTIVE_DRAFT_KEY, id);
      return id;
    }
    return existing;
  });

  // A reply/forward carries its source account; a fresh compose falls back to the
  // user's configured default account ('' → automatic, resolved to the first account
  // by `fromAccount` below).
  const [accountId, setAccountId] = useState(
    prefill.accountId ?? getPrefs().defaultComposeAccountId,
  );
  const [to, setTo] = useState((prefill.to ?? []).join(', '));
  const [cc, setCc] = useState((prefill.cc ?? []).join(', '));
  const [bcc, setBcc] = useState((prefill.bcc ?? []).join(', '));
  const toList = parseAddrs(to);
  const ccList = parseAddrs(cc);
  const bccList = parseAddrs(bcc);
  const [showExtraRecipients, setShowExtraRecipients] = useState(
    Boolean(prefill.cc?.length || prefill.bcc?.length),
  );
  const [subject, setSubject] = useState(prefill.subject ?? '');
  const [inReplyTo, setInReplyTo] = useState(prefill.inReplyTo ?? null);
  const [references, setReferences] = useState(prefill.references ?? null);
  // The \Drafts message this compose edits, if any — superseded (removed) on save/send.
  const [sourceDraftId] = useState(prefill.sourceDraftId);

  // The editor is uncontrolled; `initialHtml` is the dirty-detection baseline, while
  // `editorSeed`/`seedKey` reseed the editor's DOM on a draft restore.
  const [initialHtml] = useState(() =>
    buildInitialHtml(prefill, signatureEnabled ? signature : ''),
  );
  const [editorSeed, setEditorSeed] = useState(initialHtml);
  const [seedKey, setSeedKey] = useState(0);
  const [bodyHtml, setBodyHtml] = useState(initialHtml);
  const [attachments, setAttachments] = useState<ComposeAttachment[]>(prefill.attachments ?? []);
  const [uploads, setUploads] = useState<UploadDto[]>(prefill.uploads ?? []);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const frame = composeRef.current;
    const viewport = window.visualViewport;
    if (!frame || !viewport) return;
    // Mobile browsers can resize the visible area for the keyboard while leaving
    // the layout viewport unchanged. Keep the editor footer in the visible area.
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      frame.style.setProperty('--compose-bottom-inset', `${inset}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  // On a fresh navigation, strip the `fresh` flag from history state so a subsequent
  // reload falls through to the restore path instead of re-seeding from the prefill.
  useEffect(() => {
    if (isFresh) {
      const rest = { ...stateObj } as Record<string, unknown>;
      delete rest.fresh;
      navigate('.', { replace: true, state: rest });
    }
  }, []);

  // Browser Back closes the innermost sheet (add-contact, save/discard, send later) or
  // runs the ✕ button's unsaved-work check — never silently leaves the draft. Armed
  // after the `fresh` rewrite above, so the guard entry copies the rewritten state.
  useEffect(() => armWebBackGuard(() => void runBackHandler(), !popout), []);

  // Restore an autosaved draft after a reload (non-fresh mount with a saved record).
  useEffect(() => {
    if (isFresh) return;
    let alive = true;
    void getDraft(draftId).then((d) => {
      if (!alive || !d) return;
      setAccountId(d.accountId ?? '');
      setTo(d.to);
      setCc(d.cc);
      setBcc(d.bcc ?? '');
      setShowExtraRecipients(d.showCc || Boolean(d.cc || d.bcc));
      setSubject(d.subject);
      setInReplyTo(d.inReplyTo);
      setReferences(d.references);
      setAttachments(d.attachments);
      setUploads(d.uploads);
      setBodyHtml(d.bodyHtml);
      setEditorSeed(d.bodyHtml);
      setSeedKey((k) => k + 1);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Compare markup so applying formatting to existing text also saves the draft.
  const bodyChanged =
    bodyHtml !== initialHtml &&
    Boolean(htmlToPlainText(bodyHtml) || htmlToPlainText(initialHtml) || bodyHtml.includes('<img'));
  const isDirty =
    to !== (prefill.to ?? []).join(', ') ||
    cc !== (prefill.cc ?? []).join(', ') ||
    bcc !== (prefill.bcc ?? []).join(', ') ||
    subject !== (prefill.subject ?? '') ||
    bodyChanged ||
    uploads.length > 0 ||
    attachments.length !== (prefill.attachments?.length ?? 0);

  // Local-first autosave: persist an in-progress draft to IndexedDB
  // (debounced) so it survives a reload/refresh. Untouched composes aren't saved.
  useEffect(() => {
    if (!isDirty) return;
    const t = setTimeout(() => {
      void saveDraft({
        id: draftId,
        accountId,
        to,
        cc,
        bcc,
        showCc: showExtraRecipients,
        subject,
        bodyHtml,
        inReplyTo,
        references,
        attachments,
        uploads,
        updatedAt: Date.now(),
      });
    }, 600);
    return () => clearTimeout(t);
  }, [
    isDirty,
    draftId,
    accountId,
    to,
    cc,
    bcc,
    showExtraRecipients,
    subject,
    bodyHtml,
    inReplyTo,
    references,
    attachments,
    uploads,
  ]);

  // Name a detached composer after what's being written — the title bar is the only
  // label a popout window has.
  useEffect(() => {
    if (!popout) return;
    document.title = subject.trim() || 'New message';
  }, [popout, subject]);

  // Take over this popout's identity (it may have opened as a reader before Reply was
  // pressed) so re-opening that message elsewhere can't navigate this draft away.
  useEffect(() => {
    if (popout) claimPopoutName(`compose:${draftId}`);
  }, [popout, draftId]);

  // Closing a detached composer bypasses the discard dialog (the window chrome's ✕ is
  // outside the app), and its autosave dies with the window's sessionStorage — so warn.
  useEffect(() => {
    if (!popout || !isDirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [popout, isDirty]);

  /** Forget the persisted draft for this compose session. */
  function clearDraft() {
    sessionStorage.removeItem(ACTIVE_DRAFT_KEY);
    void deleteDraft(draftId);
  }

  /**
   * Move this in-progress compose into its own window: hand the current state over
   * (including staged uploads, which move by reference — they must NOT be deleted here),
   * drop the local autosave so the two windows can't both own it, and leave.
   * A blocked popup leaves the composer exactly as it was.
   */
  function detach() {
    const seed: ComposePrefill = {
      accountId,
      to: toList,
      cc: ccList,
      bcc: bccList,
      subject,
      bodyHtml,
      inReplyTo,
      references,
      attachments,
      uploads,
      sourceDraftId,
    };
    const handoffId = putHandoff(seed);
    if (!handoffId) {
      setError('Could not open a new window.');
      return;
    }
    if (!openPopout(`/compose?handoff=${handoffId}`, `compose:${draftId}`)) {
      setError('Your browser blocked the new window — allow pop-ups for this site.');
      return;
    }
    clearDraft();
    leave();
  }

  function cancel() {
    if (isDirty) setConfirmDiscard(true);
    else {
      clearDraft();
      leave();
    }
  }

  // Android Back leaves the composer through the same guard as the ✕ button: an
  // untouched draft just closes, a dirty one raises the save/discard dialog (which
  // claims Back for itself while open). The send-later popover opens last, so it
  // closes first.
  useBackHandler(true, cancel);
  useBackHandler(scheduleOpen, () => setScheduleOpen(false));

  /** Discard staged uploads + the persisted draft, then leave the composer. */
  function discardDraft() {
    setConfirmDiscard(false);
    for (const u of uploads) void api.deleteUpload(u.uploadId);
    clearDraft();
    leave();
  }

  /**
   * Save the in-progress message to the account's \Drafts mailbox (syncs across
   * devices), drop the local autosave, and leave. Recipients are optional for a
   * draft. Editing an existing draft passes `replaceDraftId` so the old copy is
   * removed rather than duplicated.
   */
  async function saveDraftToServer() {
    setConfirmDiscard(false);
    if (!fromAccount) {
      clearDraft();
      leave();
      return;
    }
    setSavingDraft(true);
    setError(null);
    const activeUploads = uploads.filter(
      (u) => !u.isInline || bodyHtml.includes(`data-maily-upload="${u.uploadId}"`),
    );
    const html = editorHtmlForWire(bodyHtml, activeUploads);
    const msg: SaveDraftRequest = {
      to: toList,
      cc: ccList.length ? ccList : undefined,
      bcc: bccList.length ? bccList : undefined,
      subject,
      text: htmlToPlainText(bodyHtml),
      html: html || undefined,
      inReplyTo,
      references,
      attachments: attachments.length
        ? attachments.map(({ messageId, attachmentId }) => ({ messageId, attachmentId }))
        : undefined,
      uploads: activeUploads.length
        ? activeUploads.map(({ uploadId, filename, mimeType, isInline, contentId }) => ({
            uploadId,
            filename,
            mimeType,
            isInline,
            contentId,
          }))
        : undefined,
      replaceDraftId: sourceDraftId,
    };
    try {
      await api.saveDraft(fromAccount.id, msg);
      clearDraft();
      leave();
    } catch (e) {
      setError((e as Error).message || 'Could not save draft.');
      setSavingDraft(false);
    }
  }

  async function onPickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ''; // allow re-picking the same file
    for (const file of files) {
      setUploading((n) => n + 1);
      try {
        const dto = await api.uploadAttachment(file);
        setUploads((prev) => [...prev, dto]);
      } catch (err) {
        setError((err as Error).message || `Couldn't upload ${file.name}.`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  /**
   * A dropped/pasted image must become a real related MIME part. The editor keeps a
   * data-URL preview only while composing; send/save rewrites it to this upload's CID.
   */
  async function uploadInlineImages(files: File[]): Promise<InlineImage[]> {
    const placed: InlineImage[] = [];
    for (const file of files) {
      setUploading((n) => n + 1);
      let uploadId: string | null = null;
      try {
        const dto = await api.uploadAttachment(file);
        uploadId = dto.uploadId;
        const previewSrc = await readAsDataUrl(file);
        const contentId = `maily-${dto.uploadId}@inline`;
        setUploads((prev) => [...prev, { ...dto, isInline: true, contentId }]);
        placed.push({ uploadId: dto.uploadId, previewSrc, filename: dto.filename });
      } catch (err) {
        if (uploadId) void api.deleteUpload(uploadId);
        setError((err as Error).message || `Couldn't upload ${file.name}.`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    return placed;
  }

  function removeUpload(uploadId: string) {
    setUploads((prev) => prev.filter((u) => u.uploadId !== uploadId));
    void api.deleteUpload(uploadId);
  }

  const fromAccount = useMemo(
    () => accounts?.find((a) => a.id === accountId) ?? accounts?.[0],
    [accounts, accountId],
  );

  const extraRecipientCount = ccList.length + bccList.length;
  const recipientCount = toList.length + extraRecipientCount;
  const canSend = Boolean(fromAccount && recipientCount && !sending && !savingDraft && !uploading);
  const attachmentUploads = uploads.filter((u) => !u.isInline);

  /**
   * Queue the message. With no `sendAt` it's held for the configured undo-send window and the
   * "Undo send" snackbar is armed; with a future `sendAt` it's scheduled (a confirmation notice,
   * no snackbar). Either way the backend outbox owns the actual send, so it goes out even if the
   * app closes.
   */
  async function send(sendAt?: number) {
    if (!fromAccount) return;
    if (!recipientCount) {
      setError('Add at least one recipient.');
      return;
    }
    const bad = [...toList, ...ccList, ...bccList].filter((a) => !isValidEmail(a));
    if (bad.length) {
      setError(`Check these addresses: ${bad.join(', ')}`);
      return;
    }
    const scheduled = typeof sendAt === 'number' && sendAt > Date.now();
    // Empty subject is allowed, but confirm — it's almost always an oversight.
    if (!subject.trim() && !window.confirm('Send this message without a subject?')) {
      return;
    }
    setSending(true);
    setError(null);
    const activeUploads = uploads.filter(
      (u) => !u.isInline || bodyHtml.includes(`data-maily-upload="${u.uploadId}"`),
    );
    const html = editorHtmlForWire(bodyHtml, activeUploads);
    const text = htmlToPlainText(bodyHtml);
    const msg: SendMessageRequest = {
      to: toList,
      cc: ccList.length ? ccList : undefined,
      bcc: bccList.length ? bccList : undefined,
      subject,
      text,
      html: html || undefined,
      inReplyTo,
      references,
      attachments: attachments.length
        ? attachments.map(({ messageId, attachmentId }) => ({ messageId, attachmentId }))
        : undefined,
      uploads: activeUploads.length
        ? activeUploads.map(({ uploadId, filename, mimeType, isInline, contentId }) => ({
            uploadId,
            filename,
            mimeType,
            isInline,
            contentId,
          }))
        : undefined,
      replaceDraftId: sourceDraftId,
      sendAt: scheduled ? sendAt : undefined,
    };
    try {
      const { outboxId, dueAt } = await api.send(fromAccount.id, msg);
      clearDraft();
      // A detached composer closes the moment it sends, taking its own snackbar with it —
      // hand the undo window (or the confirmation) to the main window instead.
      if (scheduled) {
        const message = `Scheduled for ${formatSchedule(dueAt)}`;
        if (popout) postToWindows({ type: 'notice', message });
        else showNotice(message);
      } else if (popout) {
        postToWindows({ type: 'staged-send', outboxId, dueAt });
      } else {
        // Arm the "Undo send" snackbar until the server's dueAt (the undo window end).
        void stageSend(outboxId, dueAt);
      }
      leave();
    } catch (e) {
      setError((e as Error).message || 'Send failed.');
      setSending(false);
    }
  }

  return (
    <div ref={composeRef} className={`compose-frame flex flex-col ${GUTTER}`}>
      <header
        className={`${READING_COLUMN} safe-top relative z-10 shrink-0 border-b border-border/65 bg-bg`}
      >
        <div className="flex items-center gap-1.5 px-4 py-2">
          <button
            onClick={cancel}
            className="-ml-2 rounded-full p-2 active:bg-surface-2"
            aria-label="Cancel"
          >
            <BackIcon />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-lg font-medium">New message</h1>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={onPickFiles}
            className="hidden"
          />
          {/* Detach the composer so the rest of the mailbox stays browsable while writing. */}
          {canPopout && (
            <button
              onClick={detach}
              className="rounded-full p-2 active:bg-surface-2"
              aria-label="Open in new window"
              title="Open in new window"
              type="button"
            >
              <NewWindowIcon />
            </button>
          )}
          <button
            onClick={() => fileInputRef.current?.click()}
            className="rounded-full p-2 active:bg-surface-2"
            aria-label="Attach files"
            type="button"
          >
            <PaperclipIcon />
          </button>
          <div className="relative shrink-0">
            <div
              className={`flex h-10 overflow-hidden rounded-full bg-accent text-on-accent ${canSend ? '' : 'opacity-40'}`}
            >
              <button
                type="button"
                onClick={() => void send()}
                disabled={!canSend}
                className="flex items-center gap-2 rounded-l-full pl-3.5 pr-3 text-sm font-medium enabled:hover:bg-on-accent/10 enabled:active:bg-on-accent/15 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-on-accent"
              >
                {sending ? <Spinner className="size-4" /> : <SendIcon className="size-4" />}
                Send
              </button>
              <span aria-hidden="true" className="my-2.5 w-px bg-on-accent/20" />
              <button
                type="button"
                onClick={() => {
                  setScheduleAt(
                    (v) => v || toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000)),
                  );
                  setScheduleOpen((o) => !o);
                }}
                disabled={!canSend}
                aria-label="Send later"
                aria-expanded={scheduleOpen}
                className="flex w-10 items-center justify-center rounded-r-full enabled:hover:bg-on-accent/10 enabled:active:bg-on-accent/15 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-on-accent"
              >
                <ClockIcon className="size-4" />
              </button>
            </div>
            {scheduleOpen && (
              <div className="absolute right-0 top-full z-20 mt-2 w-72 rounded-xl border border-border bg-surface-2 p-3 shadow-lg">
                <p className="mb-2 text-sm font-medium text-fg">Send later</p>
                <input
                  type="datetime-local"
                  value={scheduleAt}
                  min={toLocalInputValue(new Date(Date.now() + 60 * 1000))}
                  onChange={(e) => setScheduleAt(e.target.value)}
                  className="w-full rounded-lg border border-border bg-bg px-2.5 py-1.5 text-sm outline-none"
                />
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setScheduleOpen(false)}
                    className="rounded-full px-3 py-1.5 text-sm text-faint active:bg-surface-3"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ms = new Date(scheduleAt).getTime();
                      if (!Number.isFinite(ms) || ms <= Date.now()) {
                        setError('Pick a time in the future.');
                        return;
                      }
                      setScheduleOpen(false);
                      void send(ms);
                    }}
                    className="rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-on-accent active:scale-95"
                  >
                    Schedule
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <RichTextEditor
        initialHtml={editorSeed}
        resetKey={seedKey}
        onChange={setBodyHtml}
        placeholder="Write your message…"
        className="px-4 py-3"
        onInlineImages={uploadInlineImages}
      >
        <div className="shrink-0">
          {error && <p className="px-4 pt-3 text-sm text-danger">{error}</p>}

          {(accounts?.length ?? 0) > 1 && (
            <label className={ADDRESS_ROW}>
              <span className={FIELD_LABEL}>From</span>
              <select
                value={fromAccount?.id ?? ''}
                onChange={(e) => setAccountId(e.target.value)}
                className={FIELD_INPUT}
              >
                {accounts?.map((a) => (
                  <option key={a.id} value={a.id} className="bg-surface">
                    {a.displayName || a.email}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className={ADDRESS_ROW}>
            <label className={FIELD_LABEL} htmlFor="compose-to">
              To
            </label>
            <RecipientInput
              id="compose-to"
              value={to}
              onChange={setTo}
              placeholder="Add recipients"
            />
            <button
              onClick={() => setShowExtraRecipients((show) => !show)}
              className="flex min-h-8 shrink-0 items-center gap-1 rounded-full px-1.5 text-xs font-medium text-accent hover:bg-surface active:bg-surface-2"
              aria-expanded={showExtraRecipients}
              aria-controls="compose-extra-recipients"
              type="button"
            >
              Cc/Bcc
              {!showExtraRecipients && extraRecipientCount > 0 ? ` (${extraRecipientCount})` : ''}
              <ChevronDownIcon className={`size-3.5 ${showExtraRecipients ? 'rotate-180' : ''}`} />
            </button>
          </div>

          <div id="compose-extra-recipients" hidden={!showExtraRecipients}>
            {showExtraRecipients && (
              <>
                <div className={ADDRESS_ROW}>
                  <label className={FIELD_LABEL} htmlFor="compose-cc">
                    Cc
                  </label>
                  <RecipientInput id="compose-cc" value={cc} onChange={setCc} />
                </div>
                <div className={ADDRESS_ROW}>
                  <label className={FIELD_LABEL} htmlFor="compose-bcc">
                    Bcc
                  </label>
                  <RecipientInput id="compose-bcc" value={bcc} onChange={setBcc} />
                </div>
              </>
            )}
          </div>

          <label className={ADDRESS_ROW}>
            <span className={FIELD_LABEL}>Subject</span>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className={FIELD_INPUT}
            />
          </label>

          {(attachments.length > 0 || attachmentUploads.length > 0 || uploading > 0) && (
            <div className="flex flex-wrap gap-1.5 border-b border-border/65 px-4 py-2">
              {attachments.map((a) => (
                <AttachmentChip
                  key={`${a.messageId}:${a.attachmentId}`}
                  filename={a.filename || 'attachment'}
                  onRemove={() =>
                    setAttachments((prev) =>
                      prev.filter(
                        (x) => x.messageId !== a.messageId || x.attachmentId !== a.attachmentId,
                      ),
                    )
                  }
                />
              ))}
              {attachmentUploads.map((u) => (
                <AttachmentChip
                  key={u.uploadId}
                  filename={u.filename}
                  onRemove={() => removeUpload(u.uploadId)}
                />
              ))}
              {uploading > 0 && (
                <span
                  role="status"
                  className="flex min-h-8 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 text-xs text-muted"
                >
                  <Spinner className="size-3.5" />
                  Uploading…
                </span>
              )}
            </div>
          )}
        </div>
      </RichTextEditor>

      <ConfirmDialog
        open={confirmDiscard}
        title="Save this draft?"
        message="Save it to your Drafts folder (available on all your devices), or discard what you’ve written."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        neutralLabel="Save draft"
        danger
        onConfirm={discardDraft}
        onNeutral={() => void saveDraftToServer()}
        onCancel={() => setConfirmDiscard(false)}
      />
    </div>
  );
}
