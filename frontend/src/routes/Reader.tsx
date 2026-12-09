import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { MailRule, RuleMatchKind } from '@maily/shared';
import { api } from '../api/client';
import { mutateFlags } from '../state/mutate';
import {
  requestArchiveMany,
  requestDeleteMany,
  requestNotSpamMany,
  requestSpamMany,
  showNotice,
} from '../state/undo';
import { useAccounts, useFolders, useMessageDetail, useThread } from '../state/data';
import { useBackHandler } from '../state/backButton';
import { ConversationThread } from '../components/ConversationThread';
import { usePrefs } from '../state/prefs';
import { isImageDomainTrusted, senderDomain, trustImageDomain } from '../state/trustedImages';
import { plainTextToHtml } from '../ui/htmlText';
import type { MailtoLink } from '../ui/mailLink';
import { hasRemoteImages, MailHtml, MailText } from '../components/MailBody';
import { AttachmentChip } from '../components/AttachmentChip';
import { ImageAttachment, isImageAttachment } from '../components/ImageAttachment';
import { AddToCalendar } from '../components/AddToCalendar';
import { billingDocuments, FactCards } from '../components/FactCards';
import { fmtAddr, MessageHeaderDetails, SenderAvatar } from '../components/MessageHeader';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { OverflowMenu, type OverflowItem } from '../components/OverflowMenu';
import { RuleEditor, type RuleSeed } from '../components/RuleEditor';
import { blockSender, isSharedMailDomain, ruleErrorMessage } from '../state/rules';
import { Spinner } from '../ui/Spinner';
import {
  ArchiveIcon,
  BackIcon,
  BlockIcon,
  CalendarIcon,
  ChevronDownIcon,
  CloseIcon,
  ExpandIcon,
  FilterIcon,
  ForwardIcon,
  InboxIcon,
  MailIcon,
  MailOpenIcon,
  NewWindowIcon,
  PencilIcon,
  ReplyAllIcon,
  ReplyIcon,
  SpamIcon,
  SparklesIcon,
  StarIcon,
  TrashIcon,
} from '../ui/icons';
import { openAssistant, useAssistant } from '../state/assistant';
import { emailContext } from '../ui/assistantContext';
import { isNativeAndroid } from '../nativeAndroid';
import { readerDate, senderName } from '../ui/format';
import { recipientSummary } from '../ui/recipients';
import { closePopout, isPopout, openPopout, usePopoutCapable } from '../ui/popout';
import {
  buildForward,
  buildMailto,
  buildReply,
  buildReplyAll,
  canReplyAll,
} from '../state/replyPrefill';
import { OFFLINE_READ_ONLY_MESSAGE, useOnlineStatus } from '../state/connectivity';
import { GUTTER, PAGE, READING_COLUMN } from '../ui/layout';
import { ReaderPlaceholder } from '../components/ReaderPlaceholder';

/**
 * Message reader body. Driven by an explicit `id` + `onClose` so it works both as
 * the full-screen `/m/:id` route (below) and embedded in Home's split reading pane.
 * `embedded` hides the redundant back button when shown beside the list.
 */
export function ReaderView({
  id,
  onClose,
  embedded = false,
}: {
  id: string | undefined;
  onClose: () => void;
  embedded?: boolean;
}) {
  const navigate = useNavigate();
  const online = useOnlineStatus();
  const { detail, loading, error } = useMessageDetail(id);
  const accounts = useAccounts();
  const { termateUrl } = useAssistant();
  const { blockRemoteImages, conversationView, markReadSeconds, trustedImageDomains } = usePrefs();
  const [flagged, setFlagged] = useState(false);
  const [seen, setSeen] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmForever, setConfirmForever] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [deletingForever, setDeletingForever] = useState(false);
  // "Add to calendar" sheet (pre-filled from the message's enrichment drafts).
  const [addToCalendar, setAddToCalendar] = useState(false);
  // Android Back closes the sheet instead of leaving the message behind it.
  useBackHandler(addToCalendar, () => setAddToCalendar(false));
  // "Block sender/domain" awaiting confirmation, and the "Rule for this sender…" sheet.
  const [blockTarget, setBlockTarget] = useState<{ kind: RuleMatchKind; value: string } | null>(
    null,
  );
  const [ruleEditor, setRuleEditor] = useState<{ rule: MailRule | null; seed: RuleSeed } | null>(
    null,
  );
  const autoMarkedId = useRef<string | null>(null);
  // Detached-window affordance: desktop only, and never inside a popout (it's already one).
  const popout = isPopout();
  const canPopout = usePopoutCapable() && !popout;

  // Whole conversation for this message. When conversation view is on and the thread
  // has more than one message, the body area becomes a stacked thread and the header
  // actions (delete/archive/mark-read) fan out over every message in it.
  const threadMembers = useThread(id, detail?.threadId);
  const threaded = conversationView && threadMembers.length > 1;
  const threadIds = threadMembers.map((m) => m.id);

  // Reflect server flag state once the detail loads; reset the per-message image
  // override so a newly opened message starts blocked again (when blocking is on).
  useEffect(() => {
    if (detail) {
      setFlagged(detail.flagged);
      setSeen(detail.seen);
    }
    setShowImages(false);
    setDetailsOpen(false);
  }, [detail]);

  // Close the calendar sheet only when a *different* message opens — keyed on the
  // id, not `detail`: Dexie re-emits detail on every cache write (the auto-mark-read
  // above), and that re-emit must not close the sheet while the user is editing.
  useEffect(() => {
    setAddToCalendar(false);
    setBlockTarget(null);
    setRuleEditor(null);
  }, [id]);

  // Auto-mark as read on open (optimistic; server is authoritative), honouring the
  // `markReadSeconds` pref: `-1` never, `0` immediately, `>0` after a dwell timer.
  // Evaluated exactly once per opened message — keyed on the message id, NOT on the
  // seen flag. `detail` is re-emitted by Dexie on every cache write, so a manual
  // "mark unread" flips detail.seen back to false; gating on the id (instead of
  // re-checking detail.seen) stops that re-emit from re-marking the message read and
  // undoing the user's click. The dwell timer is cleared on unmount/navigation (and
  // by a manual toggle, which writes flags → re-emit → effect cleanup), so leaving
  // the message before the delay elapses leaves it unread.
  // Keyed on primitives (id + seen), NOT the `detail` object: the body refetch on
  // open re-caches the row and emits a fresh `detail` reference, and gating the
  // dwell timer on that would clear it before it fires. id/seen only change on a
  // real flag write, so the timer survives the background refetch.
  const detailId = detail?.id;
  const detailSeen = detail?.seen;
  useEffect(() => {
    if (!online || !detailId || autoMarkedId.current === detailId) return;
    autoMarkedId.current = detailId;
    if (detailSeen) return; // already read on open — nothing to auto-mark
    if (markReadSeconds < 0) return; // "never"

    const mark = () =>
      mutateFlags(
        [detailId],
        { seen: true },
        { quiet: true, onApply: (_, f) => setSeen(!!f.seen) },
      );
    if (markReadSeconds === 0) {
      mark();
      return;
    }
    const timer = setTimeout(mark, markReadSeconds * 1000);
    return () => clearTimeout(timer);
  }, [detailId, detailSeen, markReadSeconds, online]);

  // A detached window is identified by its title bar, not by an in-app header — name it
  // after the message being read.
  useEffect(() => {
    if (!popout || !detail) return;
    document.title = detail.subject || '(no subject)';
  }, [popout, detail]);

  function toggleSeen() {
    if (!detail) return;
    const next = !seen;
    // In a conversation, mark every message; otherwise just this one.
    const ids = threaded ? threadIds : [detail.id];
    mutateFlags(ids, { seen: next }, { onApply: (_, f) => setSeen(!!f.seen) });
  }

  function toggleStar() {
    if (!detail) return;
    mutateFlags([detail.id], { flagged: !flagged }, { onApply: (_, f) => setFlagged(!!f.flagged) });
  }

  function reply() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    navigate('/compose', { state: { ...buildReply(detail), fresh: true } });
  }

  function replyAll() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    navigate('/compose', { state: { ...buildReplyAll(detail, accounts ?? []), fresh: true } });
  }

  function remove() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    // Stage with an undo window (app-level snackbar persists past this navigation),
    // then leave the reader. The Trash move commits server-side once it elapses.
    // A conversation trashes every message in the thread behind one undo window.
    void requestDeleteMany(threaded ? threadIds : [detail.id]);
    onClose();
  }

  function archive() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    // Stage with an undo window (app-level snackbar persists past this navigation),
    // then leave the reader — mirroring delete. The Archive move commits server-side
    // once it elapses; a conversation archives every message behind one undo window.
    void requestArchiveMany(threaded ? threadIds : [detail.id]);
    onClose();
  }

  // Report spam / Not spam: same undo window and leave-the-reader flow as archive. A
  // conversation moves every message in the thread.
  function moveSpam(spam: boolean, label?: string) {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    const ids = threaded ? threadIds : [detail.id];
    void (spam ? requestSpamMany(ids, label) : requestNotSpamMany(ids, label));
    onClose();
  }

  // Block = a Spam rule for future mail (every account) + Report spam for this message. The
  // rule is saved first, so a refused rule never leaves the user thinking the sender is blocked.
  async function block() {
    const target = blockTarget;
    setBlockTarget(null);
    if (!target) return;
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    try {
      await blockSender(target.kind, target.value);
    } catch (e) {
      return showNotice(`Couldn’t block — ${ruleErrorMessage(e)}`);
    }
    moveSpam(true, `Blocked ${target.value}`);
  }

  // Opens the sender's existing rule when there is one, so the sheet edits it instead of
  // failing to save a duplicate.
  async function openSenderRule() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    const address = detail?.fromAddress?.trim().toLowerCase();
    if (!address) return;
    const rules = await api.rules.list().catch(() => [] as MailRule[]);
    const mine = rules.filter((r) => r.matchKind === 'sender' && r.matchValue === address);
    setRuleEditor({
      rule: mine.find((r) => r.accountId === null) ?? mine[0] ?? null,
      seed: { matchKind: 'sender', matchValue: address },
    });
  }

  function forward() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    navigate('/compose', { state: { ...buildForward(detail), fresh: true } });
  }

  /** A `mailto:` link in the message body opens our composer, not a foreign mail app. */
  function composeTo(link: MailtoLink) {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    navigate('/compose', { state: { ...buildMailto(link, detail?.accountId), fresh: true } });
  }

  /** Reopen a saved draft in the composer; saving/sending supersedes this copy. */
  function editDraft() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail) return;
    navigate('/compose', {
      state: {
        fresh: true,
        accountId: detail.accountId,
        to: detail.to.map(fmtAddr),
        cc: detail.cc.length ? detail.cc.map(fmtAddr) : undefined,
        bcc: detail.bcc?.map(fmtAddr),
        subject: detail.subject ?? undefined,
        // Seed the editor verbatim — prefer stored HTML, else wrap the plain text.
        bodyHtml: detail.bodyHtml ?? plainTextToHtml(detail.bodyText ?? ''),
        attachments: detail.attachments
          .filter((attachment) => !attachment.isInline)
          .map(({ id, filename }) => ({ messageId: detail.id, attachmentId: id, filename })),
        inReplyTo: detail.inReplyTo,
        references: detail.references,
        sourceDraftId: detail.id,
      },
    });
  }

  // A message that lives in a \Drafts folder is editable rather than repliable.
  const folders = useFolders(detail?.accountId);
  const isDraft = Boolean(
    detail && folders?.some((f) => f.role === 'drafts' && detail.folderIds.includes(f.id)),
  );
  // A message in Trash offers Restore instead of delete/archive — the "undo a mistaken delete" path.
  const isTrashed = Boolean(
    detail && folders?.some((f) => f.role === 'trash' && detail.folderIds.includes(f.id)),
  );
  const inRole = (role: string) =>
    Boolean(detail && folders?.some((f) => f.role === role && detail.folderIds.includes(f.id)));
  const isJunk = inRole('junk');
  // Less-used actions behind "⋯", so the bar fits a 360px phone. Your own Sent mail and
  // drafts can't be spam or blocked; a draft is edited, not forwarded. Block domain is left
  // out for webmail domains, where it would block everyone on that provider.
  const ownMail = isDraft || inRole('sent');
  const fromAddress = detail?.fromAddress?.trim().toLowerCase() || null;
  const fromDomain = senderDomain(fromAddress);
  // Reply all only when it reaches more people than Reply would.
  const showReplyAll = Boolean(detail && canReplyAll(detail, accounts ?? []));
  const overflowItems: OverflowItem[] = [
    {
      label: flagged ? 'Unstar' : 'Star',
      icon: <StarIcon className={`size-4 ${flagged ? 'fill-accent text-accent' : ''}`} />,
      onClick: toggleStar,
    },
    ...(isDraft
      ? []
      : [{ label: 'Forward', icon: <ForwardIcon className="size-4" />, onClick: forward }]),
    {
      label: 'Add to calendar',
      icon: <CalendarIcon className="size-4" />,
      onClick: () => setAddToCalendar(true),
    },
    // Hands this email to a Termate session as context (components/AssistantPanel.tsx). Not in
    // the Android app yet: its WebView refuses the framed Termate login's third-party cookie
    // until the shell allows it (as Nodecal's does), which takes an APK release.
    ...(termateUrl && detail && !popout && !isNativeAndroid()
      ? [
          {
            label: 'Ask Claude',
            icon: <SparklesIcon className="size-4" />,
            onClick: () => openAssistant(emailContext(detail, accounts ?? [])),
          },
        ]
      : []),
    ...(isDraft || inRole('sent')
      ? []
      : [
          isJunk
            ? {
                label: 'Not spam',
                icon: <InboxIcon className="size-4" />,
                onClick: () => moveSpam(false),
              }
            : {
                label: 'Report spam',
                icon: <SpamIcon className="size-4" />,
                onClick: () => moveSpam(true),
              },
        ]),
    ...(ownMail || isJunk || !fromAddress
      ? []
      : [
          {
            label: 'Block sender',
            icon: <BlockIcon className="size-4" />,
            onClick: () => setBlockTarget({ kind: 'sender', value: fromAddress }),
          },
          ...(fromDomain && !isSharedMailDomain(fromDomain)
            ? [
                {
                  label: 'Block domain',
                  icon: <BlockIcon className="size-4" />,
                  onClick: () => setBlockTarget({ kind: 'domain', value: fromDomain }),
                },
              ]
            : []),
        ]),
    ...(ownMail || !fromAddress
      ? []
      : [
          {
            label: 'Rule for this sender…',
            icon: <FilterIcon className="size-4" />,
            onClick: () => void openSenderRule(),
          },
        ]),
  ];

  // Restore a trashed message: MOVE it back to the Inbox + clear the tombstone (awaited server-side),
  // then leave the reader. The `mail:restored` signal re-pulls it so it reappears in the inbox.
  function restore() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail || restoring) return;
    setRestoring(true);
    api
      .restoreMessage(detail.id)
      .then(() => onClose())
      .catch(() => {
        setRestoring(false);
        showNotice('Couldn’t restore — message no longer on the server');
      });
  }

  // Delete forever (trash only): EXPUNGEs the provider's copy and purges the local one.
  // Awaited — unrecoverable, so the reader only closes once the server confirms.
  function deleteForever() {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!detail || deletingForever) return;
    setDeletingForever(true);
    api
      .deleteMessageForever(detail.id)
      .then(() => {
        showNotice('Deleted forever');
        onClose();
      })
      .catch(() => {
        setDeletingForever(false);
        showNotice('Couldn’t delete — mail server unreachable');
      });
  }

  const ownAddresses = (accounts ?? []).map((a) => a.email);
  const date = detail ? (detail.sentAt ?? detail.receivedAt) : null;
  const visibleAttachments = detail?.attachments.filter((a) => !a.isInline) ?? [];
  const documents = billingDocuments(detail?.facts);
  // A trusted sender domain bypasses blocking automatically; otherwise the per-message
  // "Show images" override applies.
  const senderTrusted = isImageDomainTrusted(detail?.fromAddress, trustedImageDomains);
  const trustDomain = senderDomain(detail?.fromAddress);
  const allowImages = !blockRemoteImages || showImages || senderTrusted;
  const imagesBlocked =
    blockRemoteImages &&
    !showImages &&
    !senderTrusted &&
    Boolean(detail?.bodyHtml && hasRemoteImages(detail.bodyHtml));

  // Embedded split pane with nothing selected yet → invitation placeholder.
  if (embedded && !id) {
    return <ReaderPlaceholder />;
  }

  // Full screen, the message sits in a centred column over the gutter. Embedded, the split
  // pane is already the column: fill it edge to edge so it stays attached to the list
  // instead of floating, centred, with gutters on both sides.
  const column = embedded ? 'w-full' : READING_COLUMN;
  // Breathing room between the toolbar's border and the subject. A phone keeps it to the
  // 16px side inset; a wide window — and always the split pane, where the toolbar runs
  // edge to edge right above the subject — gets more, so the title doesn't hug the bar.
  const subjectTop = embedded ? 'pt-6' : 'pt-4 md:pt-6';

  return (
    <div className={`flex h-full flex-col ${embedded ? 'bg-bg' : GUTTER}`}>
      <header className={`${column} safe-top sticky top-0 z-10 border-b border-border bg-bg`}>
        <div className="flex items-center gap-1 px-2 py-2">
          {!embedded && (
            <button
              onClick={onClose}
              className="rounded-full p-2 active:bg-surface-2"
              aria-label={popout ? 'Close window' : 'Back'}
            >
              {popout ? <CloseIcon /> : <BackIcon />}
            </button>
          )}
          {/* In the split pane the message can feel cramped; offer a one-tap jump to the
            full-screen reader (the list collapses, the message gets the whole width). */}
          {embedded && id && (
            <button
              onClick={() => navigate(`/m/${id}`)}
              className="rounded-full p-2 active:bg-surface-2"
              aria-label="Open full screen"
            >
              <ExpandIcon className="text-fg" />
            </button>
          )}
          {/* Detach the message into its own window so it can sit beside a reply being
            written in the main window. Blocked popups fall back to the normal route. */}
          {canPopout && id && (
            <button
              onClick={() => {
                if (!openPopout(`/m/${id}`, `m:${id}`)) navigate(`/m/${id}`);
              }}
              className="rounded-full p-2 active:bg-surface-2"
              aria-label="Open in new window"
              title="Open in new window"
            >
              <NewWindowIcon className="text-fg" />
            </button>
          )}
          <div className="flex-1" />
          {isTrashed ? (
            /* Trash toolbar: the message is awaiting disposal, so the only actions that
             make sense are the two disposal outcomes — labelled, not icon soup. */
            <>
              <button
                onClick={restore}
                disabled={!online || restoring || deletingForever}
                className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-accent active:bg-surface-2 disabled:opacity-50"
              >
                <InboxIcon className="size-4" />
                {restoring ? 'Restoring…' : 'Restore to Inbox'}
              </button>
              <button
                onClick={() => setConfirmForever(true)}
                disabled={!online || restoring || deletingForever}
                className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-danger active:bg-surface-2 disabled:opacity-50"
              >
                <TrashIcon className="size-4" />
                {deletingForever ? 'Deleting…' : 'Delete forever'}
              </button>
            </>
          ) : (
            <>
              <button
                onClick={toggleSeen}
                disabled={!online}
                className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                aria-label={seen ? 'Mark as unread' : 'Mark as read'}
              >
                {seen ? <MailIcon className="text-fg" /> : <MailOpenIcon className="text-accent" />}
              </button>
              <button
                onClick={archive}
                disabled={!online}
                className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                aria-label="Archive"
              >
                <ArchiveIcon className="text-fg" />
              </button>
              <button
                onClick={() => setConfirmDelete(true)}
                disabled={!online}
                className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                aria-label="Delete"
              >
                <TrashIcon className="text-fg" />
              </button>
              {isDraft ? (
                <button
                  onClick={editDraft}
                  disabled={!online}
                  className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                  aria-label="Edit draft"
                >
                  <PencilIcon className="text-accent" />
                </button>
              ) : (
                <>
                  <button
                    onClick={reply}
                    disabled={!online}
                    className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                    aria-label="Reply"
                  >
                    <ReplyIcon className="text-fg" />
                  </button>
                  {showReplyAll && (
                    <button
                      onClick={replyAll}
                      disabled={!online}
                      className="rounded-full p-2 active:bg-surface-2 disabled:opacity-35"
                      aria-label="Reply all"
                    >
                      <ReplyAllIcon className="text-fg" />
                    </button>
                  )}
                </>
              )}
              <OverflowMenu items={overflowItems} disabled={!online} />
            </>
          )}
        </div>
      </header>

      <main className={`flex-1 overflow-y-auto no-scrollbar`}>
        <div className={`${column} ${PAGE}`}>
          {loading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : error && !detail ? (
            <p className="px-4 py-8 text-center text-muted">
              {online
                ? 'Couldn’t load this message.'
                : 'This message body was not downloaded for offline reading.'}
            </p>
          ) : detail && threaded ? (
            <article>
              <div className={`px-4 pb-3 ${subjectTop}`}>
                <h1 className="text-xl font-semibold leading-snug">
                  {detail.subject || '(no subject)'}
                </h1>
                <p className="mt-1 text-xs text-faint">{threadMembers.length} messages</p>
              </div>
              <ConversationThread
                members={threadMembers}
                openId={id}
                accounts={accounts ?? []}
                readOnly={!online}
              />
              <div className="h-12" />
            </article>
          ) : detail ? (
            <article>
              <div className={`px-4 pb-4 ${subjectTop}`}>
                <h1 className="text-xl font-semibold leading-snug">
                  {detail.subject || '(no subject)'}
                  {/* Star moved to the ⋯ menu; a starred message still says so here. */}
                  {flagged && (
                    <StarIcon
                      className="ml-1.5 inline size-4 -translate-y-px fill-accent text-accent"
                      role="img"
                      aria-hidden={false}
                      aria-label="Starred"
                    />
                  )}
                </h1>
                {detail.localOnly && (
                  <span
                    className="mt-2 inline-block rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-faint"
                    title="Stored on this server only — no longer on the mail provider"
                  >
                    Local copy only
                  </span>
                )}
                <div className="mt-3 flex w-full items-center gap-3">
                  <SenderAvatar
                    name={detail.fromName}
                    address={detail.fromAddress}
                    accountId={detail.accountId}
                    seed={detail.id}
                    className="size-10 text-sm"
                  />
                  <button
                    onClick={() => setDetailsOpen((o) => !o)}
                    aria-expanded={detailsOpen}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">
                        {senderName(detail.fromName, detail.fromAddress)}
                      </p>
                      <p className="truncate text-xs text-faint">
                        {[recipientSummary(detail.to, detail.cc, ownAddresses), readerDate(date)]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <ChevronDownIcon
                      className={`size-4 shrink-0 text-faint transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
                    />
                  </button>
                </div>

                {detailsOpen && (
                  <div className="mt-3">
                    <MessageHeaderDetails detail={detail} />
                  </div>
                )}
              </div>

              <FactCards facts={detail.facts} />

              <div className="border-t border-border">
                {imagesBlocked && (
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 bg-surface px-4 py-2 text-sm">
                    <span className="text-muted">Remote images blocked for privacy.</span>
                    <div className="flex shrink-0 items-center gap-4">
                      {trustDomain && (
                        <button
                          onClick={() => trustImageDomain(trustDomain)}
                          className="font-medium text-accent active:opacity-70"
                        >
                          Always trust {trustDomain}
                        </button>
                      )}
                      <button
                        onClick={() => setShowImages(true)}
                        className="font-medium text-accent active:opacity-70"
                      >
                        Show images
                      </button>
                    </div>
                  </div>
                )}
                {detail.bodyHtml ? (
                  <MailHtml html={detail.bodyHtml} allowImages={allowImages} onMailto={composeTo} />
                ) : (
                  <div className="px-4 py-3">
                    <MailText text={detail.bodyText ?? '(no content)'} />
                  </div>
                )}
              </div>

              {visibleAttachments.length > 0 && (
                <div className="space-y-2 border-t border-border px-4 py-4">
                  {visibleAttachments.filter(isImageAttachment).map((a) => (
                    <ImageAttachment key={a.id} messageId={detail.id} attachment={a} />
                  ))}
                  {visibleAttachments.some((a) => !isImageAttachment(a)) && (
                    <div className="flex flex-wrap gap-2">
                      {visibleAttachments
                        .filter((a) => !isImageAttachment(a))
                        .map((a) => (
                          <AttachmentChip
                            key={a.id}
                            messageId={detail.id}
                            attachment={a}
                            document={documents.get(a.id)}
                          />
                        ))}
                    </div>
                  )}
                </div>
              )}
              <div className="h-12" />
            </article>
          ) : null}
        </div>
      </main>

      <ConfirmDialog
        open={confirmForever}
        title="Delete forever?"
        message="Permanently deletes this message from your mail provider and from this server. This can’t be undone."
        confirmLabel="Delete forever"
        danger
        onConfirm={() => {
          setConfirmForever(false);
          deleteForever();
        }}
        onCancel={() => setConfirmForever(false)}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="Delete message?"
        message="This moves the message to Trash. You can restore it from there until it’s permanently removed."
        confirmLabel="Delete"
        danger
        onConfirm={() => {
          setConfirmDelete(false);
          void remove();
        }}
        onCancel={() => setConfirmDelete(false)}
      />

      {addToCalendar && detail && (
        <AddToCalendar messageId={detail.id} onClose={() => setAddToCalendar(false)} />
      )}

      <ConfirmDialog
        open={blockTarget !== null}
        title={`Block ${blockTarget?.value ?? ''}?`}
        message={
          blockTarget?.kind === 'domain'
            ? `This message and all future mail from ${blockTarget.value} and its subdomains go to Spam, on every account. You can remove the rule in Settings → Rules.`
            : `This message and all future mail from this address go to Spam, on every account. You can remove the rule in Settings → Rules.`
        }
        confirmLabel="Block"
        danger
        onConfirm={() => void block()}
        onCancel={() => setBlockTarget(null)}
      />

      {ruleEditor && (
        <RuleEditor
          rule={ruleEditor.rule}
          seed={ruleEditor.seed}
          onClose={() => setRuleEditor(null)}
        />
      )}
    </div>
  );
}

/**
 * Full-screen `/m/:id` route: reads the id from the URL; back returns to the list.
 * In a detached window there's no list to go back to, so closing closes the window
 * (delete/archive route through the same `onClose`).
 */
export function Reader() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  return <ReaderView id={id} onClose={() => (isPopout() ? closePopout() : navigate(-1))} />;
}
