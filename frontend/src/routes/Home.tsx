import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { api } from '../api/client';
import { useAccounts, useFolders, useMessages } from '../state/data';
import { cache } from '../db/cache';
import {
  requestArchiveMany,
  requestDeleteMany,
  requestNotSpamMany,
  requestSpamMany,
  showNotice,
} from '../state/undo';
import { groupConversations } from '../state/threads';
import { mutateFlags } from '../state/mutate';
import { MessageRow } from '../components/MessageRow';
import { MessageContextMenu } from '../components/MessageContextMenu';
import { FolderDrawer } from '../components/FolderDrawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useBackHandler } from '../state/backButton';
import { ALL_ARCHIVED_ID, isArchivedView } from '../state/archived';
import { ALL_STARRED_ID, isStarredView } from '../state/starred';
import { isUnifiedView, unifiedRole, unifiedTitle, UNIFIED_INBOX_ID } from '../state/unified';
import { usePrefs } from '../state/prefs';
import { avatarHue } from '../ui/format';
import { useMediaQuery } from '../ui/useMediaQuery';
import { usePullToRefresh } from '../ui/usePullToRefresh';
import { PullToRefreshIndicator } from '../ui/PullToRefreshIndicator';
import { Spinner } from '../ui/Spinner';
import { GUTTER, LIST_COLUMN, PAGE, pinnedRight, SHELL_QUERY, SPLIT_FRAME } from '../ui/layout';
import { OFFLINE_READ_ONLY_MESSAGE, useOnlineStatus } from '../state/connectivity';
import {
  ArchiveIcon,
  CloseIcon,
  MailIcon,
  MailOpenIcon,
  MenuIcon,
  PencilIcon,
  SearchIcon,
  TrashIcon,
} from '../ui/icons';
import { ReaderPlaceholder } from '../components/ReaderPlaceholder';
import { PaneDivider } from '../components/PaneDivider';
import { listPaneWidth, useListPaneWidth } from '../ui/useListPaneWidth';

const ReaderView = lazy(() => import('./Reader').then((m) => ({ default: m.ReaderView })));

// React Router unmounts Home while a full-screen message is open. Keep the
// scroll offset and loaded window against that history entry, so Back can rebuild
// the same list depth. A newly opened folder gets a new key and starts at the top.
interface InboxPosition {
  folderId: string;
  top: number;
  rows: number;
}
const inboxPositions = new Map<string, InboxPosition>();

function rememberInbox(key: string, position: InboxPosition): void {
  inboxPositions.delete(key);
  inboxPositions.set(key, position);
  if (inboxPositions.size > 20) inboxPositions.delete(inboxPositions.keys().next().value!);
}

/** Subtle section header dividing the unread/read groups (Gmail-desktop style). */
function SectionLabel({
  children,
  count,
  divider,
}: {
  children: string;
  count?: number;
  divider?: boolean;
}) {
  return (
    <div
      className={`flex items-baseline gap-1.5 px-4 pb-0.5 text-sm font-semibold text-muted lg:pb-1 ${divider ? 'pt-2.5 lg:pt-3.5' : 'pt-1 lg:pt-2.5'}`}
    >
      {children}
      {count != null && (
        <span className="text-xs font-medium tabular-nums text-faint">{count}</span>
      )}
    </div>
  );
}

export function Home() {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const online = useOnlineStatus();

  const accounts = useAccounts();
  const prefs = usePrefs();
  // `isWide` drives the desktop chrome (top menu/search, floating compose) vs the
  // mobile bottom bar — a fixed phone/non-phone breakpoint. The split reading pane
  // has its own, configurable threshold so a wide-but-narrow window (browser vertical
  // tabs) still gets full-screen reading instead of a cramped two-pane layout.
  const isWide = useMediaQuery('(min-width: 768px)');
  const splitWide = useMediaQuery(`(min-width: ${prefs.readingPaneMinWidth}px)`);
  const splitMode = prefs.readingPane !== 'none' && splitWide;
  // Desktop: a tinted application shell carries the navigation bar, and the list (with
  // the reading pane, when split) sits in one rounded workspace inset from it.
  const shell = useMediaQuery(SHELL_QUERY);
  // List beside the reader: its width is a user-draggable share of the split frame.
  const splitRight = splitMode && prefs.readingPane === 'right';
  const listWidth = useListPaneWidth();
  const splitFrameRef = useRef<HTMLDivElement>(null);
  const folderId = params.get('folder') ?? undefined;
  const selectedId = params.get('msg') ?? undefined;
  const restoredPosition = useRef(
    folderId && inboxPositions.get(location.key)?.folderId === folderId
      ? { key: location.key, ...inboxPositions.get(location.key)! }
      : null,
  );
  const pendingPosition = useRef(restoredPosition.current);
  const listRef = useRef<HTMLElement>(null);
  const openingMessage = useRef(false);

  // In split mode a row click sets the `msg` query param (stays on Home, no remount)
  // instead of navigating to the full-screen reader.
  const selectTo = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params);
      next.set('msg', id);
      return `?${next.toString()}`;
    },
    [params],
  );
  const closeReader = useCallback(() => {
    const next = new URLSearchParams(params);
    next.delete('msg');
    setParams(next, { replace: true });
  }, [params, setParams]);
  const firstFolders = useFolders(accounts?.[0]?.id);

  // Resolve a default landing view once accounts/folders arrive: the merged Unified
  // Inbox when there's more than one account, else the sole account's inbox.
  useEffect(() => {
    if (folderId) return;
    if ((accounts?.length ?? 0) > 1) {
      setParams({ folder: UNIFIED_INBOX_ID }, { replace: true });
      return;
    }
    if (!firstFolders?.length) return;
    const inbox = firstFolders.find((f) => f.role === 'inbox') ?? firstFolders[0]!;
    setParams({ folder: inbox.id }, { replace: true });
  }, [folderId, accounts, firstFolders, setParams]);

  const folder = useLiveQuery(
    () =>
      folderId && !isArchivedView(folderId) && !isStarredView(folderId)
        ? cache.folders.get(folderId)
        : undefined,
    [folderId],
  );
  // Synthetic views (Archived, Starred, unified views) have no cached folder row — name them explicitly.
  // Every cross-account view (unified roles + All archived/starred) tags rows by account.
  const unifiedView =
    isUnifiedView(folderId) || folderId === ALL_ARCHIVED_ID || folderId === ALL_STARRED_ID;
  const folderName = isUnifiedView(folderId)
    ? unifiedTitle(folderId)
    : folderId === ALL_ARCHIVED_ID
      ? 'All archived'
      : folderId === ALL_STARRED_ID
        ? 'All starred'
        : isArchivedView(folderId)
          ? 'Archive'
          : isStarredView(folderId)
            ? 'Starred'
            : (folder?.name ?? 'Inbox');
  // Outgoing mail shows the account owner as sender on every row, so surface the
  // recipient instead. A real Sent folder keeps its existing behaviour; the unified
  // "All sent"/"All drafts" views also read as outgoing.
  const uRole = unifiedRole(folderId);
  const showRecipient = folder?.role === 'sent' || uRole === 'sent' || uRole === 'drafts';

  // In the merged inbox, tag each row with its source account so it's clear where mail
  // came from. Keyed by accountId → a coloured label pill.
  const accountById = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts]);
  const accountTagFor = useCallback(
    (accountId: string) => {
      if (!unifiedView) return undefined;
      const a = accountById.get(accountId);
      if (!a) return undefined;
      // Prefer a user-set display name; else the email domain, which cleanly tells
      // providers apart (gmail.com vs mailbox.org). Colour is keyed off the address
      // so two accounts always differ even if their labels happen to match.
      const label = a.displayName || a.email.split('@')[1] || a.email;
      return { label, hue: avatarHue(a.email) };
    },
    [unifiedView, accountById],
  );

  const { messages, loading, refreshing, hasMore, error, loadMore, refresh } = useMessages(
    folderId,
    restoredPosition.current?.rows,
  );

  const rememberPosition = useCallback(() => {
    if (!folderId || !listRef.current) return;
    rememberInbox(location.key, {
      folderId,
      top: listRef.current.scrollTop,
      rows: messages?.length ?? 0,
    });
  }, [folderId, location.key, messages]);

  // Capture on the row click before navigation; some WebViews reset the detached
  // scroller to zero as the route unmounts. The scroll listener covers Android Back
  // and other departures without a row click.
  const onListClickCapture = useCallback(
    (event: React.MouseEvent) => {
      rememberPosition();
      if (
        event.target instanceof Element &&
        event.target.closest('a[href^="/m/"]') &&
        !event.target.closest('[role="button"]')
      ) {
        openingMessage.current = true;
        window.setTimeout(() => {
          openingMessage.current = false;
        }, 250);
      }
    },
    [rememberPosition],
  );

  useEffect(() => {
    if (!folderId || !messages?.length) return;
    const previous = inboxPositions.get(location.key);
    rememberInbox(location.key, {
      folderId,
      top: listRef.current?.scrollTop ?? previous?.top ?? 0,
      rows: messages.length,
    });
  }, [folderId, location.key, messages]);

  useLayoutEffect(() => {
    const saved = pendingPosition.current;
    const el = listRef.current;
    if (!saved || !el || saved.key !== location.key || saved.folderId !== folderId || !messages)
      return;
    el.scrollTop = saved.top;
    if (el.scrollTop >= saved.top - 1 || messages.length >= saved.rows) {
      pendingPosition.current = null;
    }
  }, [folderId, location.key, messages]);

  // Give up on an offset that never becomes reachable (rows deleted while the reader
  // was open leave the list shorter than it was), or every later list update would
  // drag the scroller back down to the bottom.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      pendingPosition.current = null;
    }, 2000);
    return () => window.clearTimeout(timer);
  }, []);

  // Fold the loaded rows into conversations (one row per thread) when conversation
  // view is on; otherwise each message is its own conversation. groupConversations
  // returns them fully ordered (newest-first, unread floated up when enabled).
  const conversations = useMemo(
    () =>
      groupConversations(messages ?? [], {
        enabled: prefs.conversationView,
        unreadAtTop: prefs.unreadAtTop,
      }),
    [messages, prefs.conversationView, prefs.unreadAtTop],
  );

  // Representative (latest) id → every message id in its conversation. Thread-aware
  // actions (delete/read/archive) fan out over these so acting on a row acts on the
  // whole conversation, mirroring Gmail.
  const groupIds = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of conversations) map.set(c.latest.id, c.ids);
    return map;
  }, [conversations]);
  const expandIds = useCallback((id: string) => groupIds.get(id) ?? [id], [groupIds]);

  // Gmail-style unread/read section break: only when "unread at top" is on and the
  // list actually straddles both groups. `unreadCount` is also the index of the first
  // read conversation, since groupConversations floats unread threads ahead of read.
  const unreadCount = prefs.unreadAtTop ? conversations.filter((c) => c.anyUnread).length : 0;
  const showSections =
    prefs.unreadAtTop &&
    conversations.length > 0 &&
    unreadCount > 0 &&
    unreadCount < conversations.length;

  // Swipe-to-delete: stage the whole conversation behind one undo window (drops the
  // rows locally now, commits the Trash move server-side after the snackbar elapses).
  const handleDelete = useCallback(
    (id: string) => {
      if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
      void requestDeleteMany(expandIds(id));
    },
    [expandIds, online],
  );

  // Toggle-read across the conversation.
  const handleToggleRead = useCallback(
    (id: string, seen: boolean) => void mutateFlags(expandIds(id), { seen }),
    [expandIds],
  );

  // Star toggle stays per-message (the representative/latest), Gmail-style.
  const handleToggleFlag = useCallback(
    (id: string, flagged: boolean) => void mutateFlags([id], { flagged }),
    [],
  );

  // Archive the whole conversation (context menu): staged behind one undo window,
  // mirroring delete — drops locally now, moves each copy server-side once it elapses.
  const handleArchive = useCallback(
    (id: string) => {
      if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
      void requestArchiveMany(expandIds(id));
    },
    [expandIds, online],
  );

  // Report spam / Not spam for the whole conversation (context menu), behind one undo window.
  const handleSpam = useCallback(
    (id: string, spam: boolean) => {
      if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
      void (spam ? requestSpamMany : requestNotSpamMany)(expandIds(id));
    },
    [expandIds, online],
  );

  // ── Right-click context menu (desktop) ──────────────────────────────────────
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const openMenu = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), []);
  const closeMenu = useCallback(() => setMenu(null), []);

  // ── Multi-select (long-press / right-click a row to enter) ──────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectionMode = selectedIds.size > 0;

  // Leaving the folder abandons any selection.
  useEffect(() => setSelectedIds(new Set()), [folderId]);
  useEffect(() => {
    if (!online) setSelectedIds(new Set());
  }, [online]);

  const enterSelect = useCallback((id: string) => {
    setSelectedIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const clearSelect = useCallback(() => setSelectedIds(new Set()), []);

  // Android Back peels the inbox's overlays before it leaves the folder — whichever
  // was opened last goes first. Neither owns a history entry: the reading pane swaps
  // the `msg` param with `replace`, and multi-select is pure component state.
  useBackHandler(selectionMode, clearSelect);
  useBackHandler(splitMode && !!selectedId, closeReader);

  // Pull-down-to-refresh (touch only). Suppressed in multi-select, where dragging over
  // the list belongs to the rows rather than to navigation.
  const pull = usePullToRefresh(refresh, { enabled: !selectionMode, busy: refreshing });

  // Bulk actions select conversations (by representative id); each fans out to every
  // message in its thread so "mark read"/"archive"/"delete" hit whole conversations.
  const bulkMarkRead = useCallback(
    (seen: boolean) => {
      if (mutateFlags([...selectedIds].flatMap(expandIds), { seen })) clearSelect();
    },
    [selectedIds, expandIds, clearSelect],
  );
  const bulkArchive = useCallback(() => {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    // Stage the whole selection behind one undo window, mirroring bulk delete.
    void requestArchiveMany([...selectedIds].flatMap(expandIds));
    clearSelect();
  }, [selectedIds, expandIds, clearSelect, online]);
  const bulkDelete = useCallback(() => {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    // Stage the whole selection behind one undo window (snapshots + optimistic
    // removal), mirroring swipe-to-delete so a bulk delete is just as recoverable.
    void requestDeleteMany([...selectedIds].flatMap(expandIds));
    clearSelect();
  }, [selectedIds, expandIds, clearSelect, online]);

  // Purge Trash (local only): shown when viewing a concrete account's trash folder. Reclaims the
  // disk used by everything in it, keeping a no-resync tombstone; the provider's Trash is untouched.
  const isTrashFolder = folder?.role === 'trash';
  const viewRole = folder?.role ?? uRole;
  const spamAction =
    viewRole === 'junk'
      ? 'not'
      : viewRole === 'sent' || viewRole === 'drafts' || viewRole === 'trash'
        ? null
        : 'report';
  // Trash is hidden from normal search results, so opening Search from a trash view
  // (account or unified) pre-scopes the query with the `in:trash` operator.
  // (Trailing space so the user can type terms straight after the prefilled operator.)
  const searchHref =
    isTrashFolder || uRole === 'trash' ? `/search?q=${encodeURIComponent('in:trash ')}` : '/search';
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const purgeTrash = useCallback(() => {
    if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
    if (!folder || purging) return;
    setPurging(true);
    api.cleanup
      .purgeTrash(folder.id)
      .then((r) =>
        showNotice(`Purged ${r.purged.toLocaleString()} from Trash — local disk reclaimed`),
      )
      .catch(() => showNotice('Couldn’t purge Trash — try again'))
      .finally(() => {
        setPurging(false);
        setConfirmPurge(false);
      });
  }, [folder, purging, online]);

  // Infinite scroll sentinel.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const obs = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadMore(), {
      rootMargin: '400px',
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadMore, messages]);

  // Header bars. The folder bar heads the list on a phone or tablet; in the desktop
  // shell, the shell bar above the workspace takes its place. The multi-select bar acts
  // on the list, so it always heads the list pane.
  const navButton = 'rounded-full p-2 text-fg active:bg-surface-2';
  const shellButton = 'rounded-full p-2 text-fg transition-colors hover:bg-fg/5 active:bg-fg/10';
  const emptyTrashButton = isTrashFolder && ((messages?.length ?? 0) > 0 || purging) && (
    <button
      onClick={() => setConfirmPurge(true)}
      disabled={!online || purging}
      className={`rounded-full px-3 py-1.5 text-sm font-medium text-danger disabled:opacity-50 ${
        shell ? 'hover:bg-fg/5 active:bg-fg/10' : 'active:bg-surface-2'
      }`}
      aria-label="Empty Trash"
    >
      {purging ? 'Emptying…' : 'Empty Trash'}
    </button>
  );
  const selectionBar = (
    <div className="flex min-h-14 items-center gap-1 px-2 py-2">
      <button
        onClick={clearSelect}
        className="rounded-full p-2 text-fg active:bg-surface-2"
        aria-label="Cancel selection"
      >
        <CloseIcon />
      </button>
      <h1 className="flex-1 truncate text-lg font-semibold tabular-nums">{selectedIds.size}</h1>
      <button
        onClick={() => bulkMarkRead(true)}
        className="rounded-full p-2 text-fg active:bg-surface-2"
        aria-label="Mark as read"
      >
        <MailOpenIcon />
      </button>
      <button
        onClick={() => bulkMarkRead(false)}
        className="rounded-full p-2 text-fg active:bg-surface-2"
        aria-label="Mark as unread"
      >
        <MailIcon />
      </button>
      <button
        onClick={bulkArchive}
        className="rounded-full p-2 text-fg active:bg-surface-2"
        aria-label="Archive"
      >
        <ArchiveIcon />
      </button>
      <button
        onClick={bulkDelete}
        className="rounded-full p-2 text-fg active:bg-surface-2"
        aria-label="Delete"
      >
        <TrashIcon />
      </button>
    </div>
  );
  const folderBar = (
    <div className="flex min-h-12 items-center gap-1 px-2 pb-0.5 pt-1.5">
      {/* On mobile, Folders/Search live in the bottom bar; keep them up top on wide screens. */}
      {isWide && (
        <button onClick={() => setDrawerOpen(true)} className={navButton} aria-label="Folders">
          <MenuIcon />
        </button>
      )}
      <h1 className="flex-1 truncate px-2 text-lg font-semibold capitalize">{folderName}</h1>
      {emptyTrashButton}
      {isWide && (
        <Link to={searchHref} className={navButton} aria-label="Search">
          <SearchIcon />
        </Link>
      )}
    </div>
  );

  // Desktop shell bar. Everything here belongs to the list, so it spans the list's
  // column only: the menu and title line up with the rows' avatars and names, Search
  // and a labelled Compose end at the rows' right edge. Over a side reading pane it
  // tracks the list's (draggable) width and leaves the reader's side of the bar empty.
  const shellBar = (
    <div className="flex min-h-[52px] items-center">
      <div
        className={`flex min-w-0 items-center gap-1 pl-2 pr-4 ${splitRight ? 'shrink-0' : 'flex-1'}`}
        style={splitRight ? { width: listPaneWidth(listWidth.ratio) } : undefined}
      >
        <button onClick={() => setDrawerOpen(true)} className={shellButton} aria-label="Folders">
          <MenuIcon />
        </button>
        <h1 className="min-w-0 flex-1 truncate px-3 text-lg font-semibold capitalize">
          {folderName}
        </h1>
        {emptyTrashButton}
        <Link to={searchHref} className={shellButton} aria-label="Search">
          <SearchIcon />
        </Link>
        <Link
          to="/compose"
          state={{ fresh: true }}
          className="ml-1 flex h-9 shrink-0 items-center gap-2 rounded-full bg-accent pl-3 pr-4 text-sm font-medium text-on-accent transition hover:brightness-105 active:scale-[0.97]"
          aria-label="Compose"
        >
          <PencilIcon className="size-[18px] shrink-0" />
          Compose
        </Link>
      </div>
    </div>
  );

  // In the split, or in the shell's workspace, the list fills its pane (the frame around
  // it is the column); on its own it centres in LIST_COLUMN over the gutter.
  const listColumn = splitMode || shell ? 'w-full' : LIST_COLUMN;
  const listPane = (
    <div className={`flex h-full min-h-0 flex-col ${splitMode || shell ? 'bg-bg' : GUTTER}`}>
      {(!shell || selectionMode) && (
        <header className={`${listColumn} safe-top sticky top-0 z-10 bg-bg`}>
          {selectionMode ? selectionBar : folderBar}
        </header>
      )}

      <main
        ref={listRef}
        className="flex-1 overflow-y-auto no-scrollbar"
        onScroll={() => {
          if (openingMessage.current && listRef.current?.scrollTop === 0) return;
          rememberPosition();
        }}
        onClickCapture={onListClickCapture}
        {...pull.handlers}
      >
        <PullToRefreshIndicator
          distance={pull.distance}
          progress={pull.progress}
          refreshing={pull.refreshing}
          dragging={pull.dragging}
        />
        <div className={`${listColumn} ${PAGE}`}>
          {error && <p className="px-4 py-2 text-sm text-danger">Couldn’t refresh: {error}</p>}

          {loading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : conversations.length > 0 ? (
            <>
              {conversations.map((c, i) => {
                // Render the latest message as the conversation row, but reflect the
                // whole thread's state: unread if ANY member is unread, flagged if any
                // is flagged. Multi-sender threads show the participant list as the name.
                const repr = { ...c.latest, seen: !c.anyUnread, flagged: c.anyFlagged };
                const id = c.latest.id;
                const displayName =
                  !showRecipient && c.count > 1 && c.participants.length > 1
                    ? c.participants.join(', ')
                    : undefined;
                return (
                  <Fragment key={id}>
                    {showSections && i === 0 && (
                      <SectionLabel count={unreadCount}>Unread</SectionLabel>
                    )}
                    {showSections && i === unreadCount && <SectionLabel divider>Read</SectionLabel>}
                    <MessageRow
                      message={repr}
                      onDelete={handleDelete}
                      onToggleRead={handleToggleRead}
                      onToggleFlag={handleToggleFlag}
                      readOnly={!online}
                      isWide={isWide}
                      swipeRight={prefs.swipeRight}
                      swipeLeft={prefs.swipeLeft}
                      to={splitMode ? selectTo(id) : undefined}
                      selected={splitMode && !!selectedId && c.ids.includes(selectedId)}
                      selectionMode={selectionMode}
                      checked={selectedIds.has(id)}
                      onEnterSelect={online ? enterSelect : undefined}
                      onToggleSelect={online ? toggleSelect : undefined}
                      onContextMenu={online ? openMenu : undefined}
                      showRecipient={showRecipient}
                      accountTag={accountTagFor(c.latest.accountId)}
                      threadCount={c.count}
                      displayName={displayName}
                    />
                  </Fragment>
                );
              })}
              <div ref={sentinel} className="flex justify-center py-6">
                {refreshing && hasMore && <Spinner />}
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 py-20 text-center text-muted">
              <p>No messages here.</p>
              {refreshing && <Spinner />}
            </div>
          )}
        </div>
      </main>
    </div>
  );

  // List and reading pane, side by side (or stacked) and attached: one divider between
  // them, no gap. Outside the shell the pair is its own centred frame over the gutter;
  // inside it, the shell's rounded workspace is the frame.
  const panes = splitMode ? (
    <div
      ref={splitFrameRef}
      className={`flex h-full ${prefs.readingPane === 'right' ? 'flex-row' : 'flex-col'} ${
        shell ? '' : `${SPLIT_FRAME} bg-bg min-[120rem]:border-x min-[120rem]:border-border`
      }`}
    >
      <div
        className={
          splitRight
            ? 'relative shrink-0 border-r border-border'
            : 'h-1/2 shrink-0 border-b border-border'
        }
        style={splitRight ? { width: listPaneWidth(listWidth.ratio) } : undefined}
      >
        {listPane}
        {splitRight && (
          <PaneDivider
            frameRef={splitFrameRef}
            ratio={listWidth.ratio}
            onChange={listWidth.setRatio}
            onCommit={listWidth.save}
          />
        )}
      </div>
      <div className="min-h-0 min-w-0 flex-1">
        {selectedId ? (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center">
                <Spinner />
              </div>
            }
          >
            <ReaderView id={selectedId} onClose={closeReader} embedded />
          </Suspense>
        ) : (
          <ReaderPlaceholder />
        )}
      </div>
    </div>
  ) : (
    listPane
  );

  // The shell's top bar and its workspace share one column, so the bar's controls line
  // up with the workspace edges even when an ultrawide centres them.
  const shellColumn = splitMode ? SPLIT_FRAME : LIST_COLUMN;

  return (
    <div className={`flex h-full flex-col ${shell ? 'bg-shell' : splitMode ? GUTTER : ''}`}>
      {shell && (
        <header className="safe-top shrink-0 px-2.5">
          <div className={shellColumn}>{shellBar}</div>
        </header>
      )}
      <div className={`min-h-0 flex-1 ${shell ? 'px-2.5 pb-2.5' : ''}`}>
        {shell ? (
          // The workspace: one rounded surface holding both panes, separated from the
          // shell by tone alone (no border, no shadow). It clips its panes to the
          // corners; each pane scrolls inside it. Compose lives in the shell bar.
          <div className={`${shellColumn} relative h-full overflow-hidden rounded-[18px] bg-bg`}>
            {panes}
          </div>
        ) : (
          panes
        )}
      </div>

      {/* Mobile bottom bar: Folders, Search, Compose within thumb reach. It sits in the
          layout (not fixed over the list) so mail never scrolls underneath it. The app
          shell already ends above Android's navigation area; the bar pulls its surface
          down into that inset and pads it back, so its colour reaches the screen edge. */}
      {!isWide && !selectionMode && (
        <nav className="safe-bottom mb-[calc(-1*var(--app-safe-area-bottom))] flex shrink-0 items-center bg-surface">
          <button
            onClick={() => setDrawerOpen(true)}
            className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-nav transition-colors active:bg-surface-3 active:text-fg"
            aria-label="Folders"
          >
            <MenuIcon />
            <span className="text-xs">Folders</span>
          </button>
          <Link
            to={searchHref}
            className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 py-1.5 text-nav transition-colors active:bg-surface-3 active:text-fg"
            aria-label="Search"
          >
            <SearchIcon />
            <span className="text-xs">Search</span>
          </Link>
          {/* Compose is an action, not a destination: a tonal pill with the label beside
              the icon, so it can't be mistaken for a selected tab. Still anchored in the
              bar (no floating button), occupying the same third as before. */}
          <div className="flex min-h-14 flex-1 items-center justify-center px-2 py-1.5">
            <Link
              to="/compose"
              state={{ fresh: true }}
              className="flex h-11 w-full max-w-40 items-center justify-center gap-2 rounded-2xl bg-accent-soft px-4 text-accent transition active:scale-[0.97] active:brightness-95"
              aria-label="Compose"
            >
              <PencilIcon className="size-5 shrink-0" />
              <span className="text-sm font-medium">Compose</span>
            </Link>
          </div>
        </nav>
      )}

      {/* Tablets keep the floating compose button over the window; on mobile compose
          moves into the bottom bar, and in the desktop shell it is a labelled button in
          the shell bar, above the list. */}
      {isWide && !shell && !selectionMode && (
        <Link
          to="/compose"
          state={{ fresh: true }}
          // Pinned to the content's right edge, not the window's: on an ultrawide the
          // window edge is far from the centred list.
          style={{ right: pinnedRight(splitMode ? 120 : 64) }}
          className="fixed bottom-[calc(1.25rem+var(--app-safe-area-bottom))] z-10 flex size-14 items-center justify-center rounded-full bg-accent text-on-accent shadow-lg shadow-accent/30 transition active:scale-95"
          aria-label="Compose"
        >
          <PencilIcon />
        </Link>
      )}

      <FolderDrawer
        open={drawerOpen}
        onOpen={() => setDrawerOpen(true)}
        onClose={() => setDrawerOpen(false)}
        accounts={accounts ?? []}
        selectedFolderId={folderId}
        onSelect={(f) => setParams({ folder: f.id })}
        swipeToOpen={!isWide}
      />

      <ConfirmDialog
        open={confirmPurge}
        title="Empty Trash?"
        message="Permanently removes this Trash's local copies and reclaims disk on this server. It does NOT delete from your mail provider — those copies stay in the provider's Trash and auto-purge on their own schedule. This can't be undone locally."
        confirmLabel="Empty Trash"
        danger
        onConfirm={purgeTrash}
        onCancel={() => setConfirmPurge(false)}
      />

      {menu &&
        (() => {
          const target = messages?.find((m) => m.id === menu.id);
          return target ? (
            <MessageContextMenu
              message={target}
              accounts={accounts ?? []}
              x={menu.x}
              y={menu.y}
              onClose={closeMenu}
              onToggleRead={handleToggleRead}
              onArchive={handleArchive}
              onSpam={handleSpam}
              spam={spamAction}
              onDelete={handleDelete}
              onSelect={enterSelect}
            />
          ) : null;
        })()}
    </div>
  );
}
