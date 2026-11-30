import { useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AccountDto, FolderDto, FolderRole } from '@maily/shared';
import { cache } from '../db/cache';
import { reloadFolders, useFolders } from '../state/data';
import { archivedFolder } from '../state/archived';
import { starredFolder, isStarredView } from '../state/starred';
import { ALL_ACCOUNTS, unifiedFolderFor } from '../state/unified';
import { useAuth } from '../state/auth';
import { useBackHandler } from '../state/backButton';
import { usePrefs } from '../state/prefs';
import { avatarHue, tonalHue } from '../ui/format';
import {
  ArchiveIcon,
  ChevronDownIcon,
  ClockIcon,
  DraftIcon,
  FolderIcon,
  InboxIcon,
  LockIcon,
  SendIcon,
  SettingsIcon,
  SparklesIcon,
  SpamIcon,
  StarIcon,
  TrashIcon,
  UsersIcon,
} from '../ui/icons';

const ROLE_ORDER: Record<FolderRole, number> = {
  inbox: 0,
  drafts: 2,
  sent: 3,
  archive: 4,
  junk: 5,
  trash: 6,
  custom: 7,
};

/** Role → icon. Roles are normalised per provider on the backend, so mapping by
 * role (not folder name) is inherently provider-aware (Gmail labels vs mailbox.org). */
const ROLE_ICON: Record<FolderRole, ComponentType<SVGProps<SVGSVGElement>>> = {
  inbox: InboxIcon,
  drafts: DraftIcon,
  sent: SendIcon,
  archive: ArchiveIcon,
  junk: SpamIcon,
  trash: TrashIcon,
  custom: FolderIcon,
};

/** Canonical drawer labels for the well-known roles, so the same view reads the same
 * across providers (e.g. Gmail's "Spam" and mailbox.org's "Junk" both show as "Spam").
 * Custom folders/labels keep their server-given name. */
const ROLE_LABEL: Partial<Record<FolderRole, string>> = {
  inbox: 'Inbox',
  drafts: 'Drafts',
  sent: 'Sent',
  archive: 'Archive',
  junk: 'Spam',
  trash: 'Trash',
};

/** Display name for a folder row: a canonical label for role folders, else the
 * server-given name (custom labels, and the synthetic Starred view). */
function labelForFolder(f: FolderDto): string {
  return (f.role !== 'custom' && ROLE_LABEL[f.role]) || f.name;
}

/** Custom folders/labels whose name matches a well-known flag-derived view get a
 * meaningful icon instead of the generic folder. The synthetic Starred view and
 * Gmail's `[Gmail]/Starred` label both match on name. */
function iconForFolder(f: FolderDto): ComponentType<SVGProps<SVGSVGElement>> {
  if (f.role === 'custom' && /^(starred|flagged)$/i.test(f.name.trim())) return StarIcon;
  return ROLE_ICON[f.role] ?? FolderIcon;
}

/**
 * Every drawer destination is a 44px touch target (the outer button/link) holding a
 * shorter 40px inset pill (Material 3 navigation drawer item), so the selected
 * indicator stays compact while the target stays accessible; adjacent pills get a
 * 4px breathing gap for free. The active pill fills with the tonal container.
 */
const TARGET = 'group mr-3 flex h-11 items-center text-left';
/** Utility rows sit flush with the group headers; folder rows are indented under theirs. */
const TARGET_TOP = `${TARGET} ml-3 w-[calc(100%-1.5rem)]`;
const TARGET_NESTED = `${TARGET} ml-6 w-[calc(100%-2.25rem)]`;
const PILL =
  'flex h-10 w-full min-w-0 items-center gap-3 rounded-full px-4 text-[15px] transition-colors';
const PILL_IDLE = 'text-fg group-active:bg-surface-3';
const PILL_ACTIVE = 'bg-tonal font-medium text-on-tonal';

/** Roles whose unread count is worth a badge: the inbox and the user's own labels.
 * Sent/Drafts/Trash/Spam unread is noise. */
const COUNTED_ROLES: ReadonlySet<FolderRole> = new Set(['inbox', 'custom']);

/** Subtle trailing count; nothing when zero or unknown (synthetic views). */
function UnreadCount({ n, active }: { n: number | undefined; active: boolean }) {
  if (!n) return null;
  return (
    <span
      className={`ml-auto shrink-0 pl-2 text-xs font-medium tabular-nums ${active ? 'text-on-tonal' : 'text-muted'}`}
    >
      {n > 999 ? '999+' : n}
    </span>
  );
}

/** A single folder/label row, indented one step under its group header. */
function FolderRow({
  folder,
  selectedFolderId,
  onSelect,
  unread,
}: {
  folder: FolderDto;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
  /** Overrides the folder's own count (the unified inbox sums its accounts). */
  unread?: number;
}) {
  const active = folder.id === selectedFolderId;
  const Icon = iconForFolder(folder);
  const count = unread ?? (COUNTED_ROLES.has(folder.role) ? folder.unread : undefined);
  return (
    <li>
      <button
        onClick={() => onSelect(folder)}
        aria-current={active ? 'page' : undefined}
        className={TARGET_NESTED}
      >
        <span className={`${PILL} ${active ? PILL_ACTIVE : PILL_IDLE}`}>
          <Icon className={`size-5 shrink-0 ${active ? '' : 'opacity-70'}`} />
          <span className="truncate capitalize">{labelForFolder(folder)}</span>
          <UnreadCount n={count} active={active} />
        </span>
      </button>
    </li>
  );
}

/** Group header (account / "All accounts"): toggles the group's non-inbox folders. */
const GROUP_HEADER =
  'mx-3 flex h-10 w-[calc(100%-1.5rem)] items-center gap-2 rounded-full px-4 text-left text-sm font-medium text-muted active:bg-surface-3';
/** Groups are told apart by spacing alone — no rules between accounts. */
const GROUP = 'pt-2 first:pt-0';

/** A utility destination in the pinned footer (Contacts, Settings, …). */
function UtilityLink({
  to,
  icon: Icon,
  label,
  onClose,
}: {
  to: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  label: string;
  onClose: () => void;
}) {
  return (
    <Link to={to} onClick={onClose} className={TARGET_TOP}>
      <span className={`${PILL} ${PILL_IDLE}`}>
        <Icon className="size-5 shrink-0 opacity-70" />
        <span className="truncate">{label}</span>
      </span>
    </Link>
  );
}

function AccountFolders({
  account,
  drawerOpen,
  collapsed,
  onToggleCollapse,
  selectedFolderId,
  onSelect,
}: {
  account: AccountDto;
  drawerOpen: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
}) {
  const folders = useFolders(account.id);
  const hidden = usePrefs().hiddenFolderIds;
  // Unread counts change whenever mail is read or arrives; re-pull them each time the
  // drawer opens so the badges are current when they're actually looked at.
  useEffect(() => {
    if (drawerOpen) void reloadFolders(account.id);
  }, [drawerOpen, account.id]);
  // Sort smart views among the role folders: Starred sits right after Archive (4).
  const sortKey = (f: FolderDto) => (isStarredView(f.id) ? 4.5 : (ROLE_ORDER[f.role] ?? 9));
  const sorted = (folders ?? [])
    .slice()
    // Drop the provider's real Starred folder (Gmail's [Gmail]/Starred); the
    // provider-agnostic virtual Starred view below replaces it for every account.
    .filter((f) => !(f.role === 'custom' && /^(starred|flagged)$/i.test(f.name.trim())))
    // The raw archive folder (Gmail "All Mail") holds everything; swap it for the
    // virtual "Archived" smart view so the entry actually means archived mail.
    .map((f) => (f.role === 'archive' ? archivedFolder(account.id) : f))
    // Flag-derived Starred view, synthesised consistently for every account.
    .concat(starredFolder(account.id))
    // Labels the user chose to hide (Settings → Labels) drop out of the drawer.
    .filter((f) => !hidden.includes(f.id))
    .sort((a, b) => sortKey(a) - sortKey(b) || a.name.localeCompare(b.name));

  // INBOX stays pinned and always visible; collapsing tucks away the rest so a
  // multi-provider sidebar isn't a wall of icons.
  const inbox = sorted.filter((f) => f.role === 'inbox');
  const rest = sorted.filter((f) => f.role !== 'inbox');

  return (
    <div className={GROUP}>
      <button onClick={onToggleCollapse} aria-expanded={!collapsed} className={GROUP_HEADER}>
        <ChevronDownIcon
          className={`size-3.5 shrink-0 transition-transform ${collapsed ? '-rotate-90' : ''}`}
        />
        {/* Same hue as this account's label on inbox rows (both keyed off the
            address), so the two read as one colour system. */}
        <span
          className="tonal-dot size-2 shrink-0 rounded-full"
          style={tonalHue(avatarHue(account.email))}
          aria-hidden="true"
        />
        <span className="truncate">{account.email}</span>
      </button>
      <ul>
        {inbox.map((f) => (
          <FolderRow
            key={f.id}
            folder={f}
            selectedFolderId={selectedFolderId}
            onSelect={onSelect}
          />
        ))}
        {!collapsed &&
          rest.map((f) => (
            <FolderRow
              key={f.id}
              folder={f}
              selectedFolderId={selectedFolderId}
              onSelect={onSelect}
            />
          ))}
      </ul>
    </div>
  );
}

/**
 * Cross-account "All accounts" group: the unified inbox (pinned, always visible)
 * plus every other merged view — Drafts, Sent, Archive, Starred, Spam, Trash, in the
 * same order as an account's folders — tucked under a collapse. The inbox is what's
 * used day-to-day, so the rest stays collapsed by default. Custom labels don't merge
 * across accounts (no shared identity), so they stay under their own account.
 */
function UnifiedFolders({
  accountIds,
  collapsed,
  onToggleCollapse,
  selectedFolderId,
  onSelect,
}: {
  accountIds: string[];
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
}) {
  const inbox = unifiedFolderFor('inbox');
  // The merged inbox's count is the sum of the accounts' inbox counts, read from the
  // folder cache the account groups below keep fresh.
  const key = accountIds.join(',');
  const inboxUnread = useLiveQuery(
    () =>
      cache.folders
        .where('accountId')
        .anyOf(key ? key.split(',') : [])
        .filter((f) => f.role === 'inbox')
        .toArray()
        .then((rows) => rows.reduce((sum, f) => sum + (f.unread ?? 0), 0)),
    [key],
  );
  const rest = [
    unifiedFolderFor('drafts'),
    unifiedFolderFor('sent'),
    archivedFolder(ALL_ACCOUNTS),
    starredFolder(ALL_ACCOUNTS),
    unifiedFolderFor('junk'),
    unifiedFolderFor('trash'),
  ];
  return (
    <div className={GROUP}>
      <button onClick={onToggleCollapse} aria-expanded={!collapsed} className={GROUP_HEADER}>
        <ChevronDownIcon
          className={`size-3.5 shrink-0 transition-transform ${collapsed ? '-rotate-90' : ''}`}
        />
        <span className="truncate">All accounts</span>
      </button>
      <ul>
        <FolderRow
          folder={inbox}
          selectedFolderId={selectedFolderId}
          onSelect={onSelect}
          unread={inboxUnread}
        />
        {!collapsed &&
          rest.map((f) => (
            <FolderRow
              key={f.id}
              folder={f}
              selectedFolderId={selectedFolderId}
              onSelect={onSelect}
            />
          ))}
      </ul>
    </div>
  );
}

/** Past this fraction of the drawer width (on release) the open/close gesture commits. */
const SWIPE_COMMIT_FRACTION = 0.3;

export function FolderDrawer({
  open,
  onOpen,
  onClose,
  accounts,
  selectedFolderId,
  onSelect,
  swipeToOpen = false,
}: {
  open: boolean;
  /** Request opening the drawer (edge-swipe gesture). */
  onOpen?: () => void;
  onClose: () => void;
  accounts: AccountDto[];
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
  /** Enable the left-edge swipe-to-open affordance (mobile only). */
  swipeToOpen?: boolean;
}) {
  // The drawer is an overlay with no history entry, so Android Back has to be told
  // to close it instead of leaving the folder underneath.
  useBackHandler(open, onClose);

  const { logout } = useAuth();
  const { collapseAccountsByDefault } = usePrefs();
  // Per-section collapse overrides. Accounts default to the persisted
  // `collapseAccountsByDefault` pref; the unified "All accounts" group defaults
  // collapsed (only its inbox is used day-to-day). This map records only the sections
  // the user has explicitly flipped this session (the drawer stays mounted, so it
  // persists across open/close) — a transient view preference, not synced.
  const UNIFIED_KEY = '__unified__';
  const [overrides, setOverrides] = useState<Map<string, boolean>>(() => new Map());
  const isCollapsed = (id: string, fallback: boolean) => overrides.get(id) ?? fallback;
  const toggleCollapse = (id: string, current: boolean) =>
    setOverrides((prev) => new Map(prev).set(id, !current));

  // ── Swipe gestures (mobile) ─────────────────────────────────────────────────
  // `drag` is the live finger offset in px while a gesture is in flight (null =
  // settled, so the CSS class transition drives the snap). We follow the finger
  // and commit on release past SWIPE_COMMIT_FRACTION of the measured width.
  const asideRef = useRef<HTMLElement>(null);
  const startX = useRef(0);
  const startY = useRef(0);
  // Axis lock so a vertical scroll inside the drawer isn't mistaken for a close-swipe.
  const axis = useRef<'none' | 'h' | 'v'>('none');
  const dragRef = useRef(0); // mirrors `drag` for the touchend decision (avoids stale state)
  const [drag, setDrag] = useState<number | null>(null);
  const width = () => asideRef.current?.offsetWidth ?? 288;

  const setDragBoth = (px: number) => {
    dragRef.current = px;
    setDrag(px);
  };

  function gestureStart(e: React.TouchEvent) {
    startX.current = e.touches[0]!.clientX;
    startY.current = e.touches[0]!.clientY;
    axis.current = 'none';
    setDragBoth(0);
  }

  /** Resolve the gesture axis once movement is unambiguous; returns the horizontal delta. */
  function resolveAxis(e: React.TouchEvent): number {
    const dx = e.touches[0]!.clientX - startX.current;
    const dy = e.touches[0]!.clientY - startY.current;
    if (axis.current === 'none' && Math.abs(dx) + Math.abs(dy) > 8) {
      axis.current = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    }
    return dx;
  }

  // Opening drag: starts in the left-edge catcher, travels right (0…width).
  function onEdgeMove(e: React.TouchEvent) {
    const dx = resolveAxis(e);
    if (axis.current !== 'h') return;
    setDragBoth(Math.max(0, Math.min(dx, width())));
  }
  function onEdgeEnd() {
    if (dragRef.current > width() * SWIPE_COMMIT_FRACTION) onOpen?.();
    setDrag(null);
  }

  // Closing drag: starts on the open drawer, travels left (-width…0).
  function onDrawerMove(e: React.TouchEvent) {
    const dx = resolveAxis(e);
    if (axis.current !== 'h') return;
    setDragBoth(Math.max(-width(), Math.min(dx, 0)));
  }
  function onDrawerEnd() {
    if (dragRef.current < -width() * SWIPE_COMMIT_FRACTION) onClose();
    setDrag(null);
  }

  // While dragging, follow the finger with an inline transform (no transition);
  // otherwise let the translate class + transition snap to the open/closed rest state.
  const dragging = drag !== null;
  const dragStyle = dragging
    ? {
        transform: open ? `translateX(${drag}px)` : `translateX(calc(-100% + ${drag}px))`,
        transition: 'none' as const,
      }
    : undefined;

  return (
    <>
      {/* Left-edge catcher: invisible strip that starts the open gesture. Sits clear
          of the bottom nav bar, and only while the drawer is closed. */}
      {swipeToOpen && !open && (
        <div
          onTouchStart={gestureStart}
          onTouchMove={onEdgeMove}
          onTouchEnd={onEdgeEnd}
          className="fixed bottom-24 left-0 top-0 z-20 w-5"
          aria-hidden
        />
      )}
      <div
        onClick={onClose}
        className={`fixed inset-0 z-20 bg-black/50 transition-opacity ${
          open || dragging ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />
      <aside
        ref={asideRef}
        onTouchStart={open ? gestureStart : undefined}
        onTouchMove={open ? onDrawerMove : undefined}
        onTouchEnd={open ? onDrawerEnd : undefined}
        style={dragStyle}
        // Three regions: a fixed header, the folder list (takes all remaining height
        // and scrolls on its own) and the utility footer pinned above the Android
        // navigation area. Expanding accounts only ever grows the middle scroller, so
        // Settings and Lock can't be pushed off-screen. Left inset padding keeps rows
        // clear of a landscape cutout.
        className={`safe-top fixed inset-y-0 left-0 z-30 flex w-72 max-w-[80%] flex-col overflow-hidden rounded-r-[28px] bg-surface pl-[var(--app-safe-area-left)] transition-transform duration-200 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="shrink-0 px-7 pb-1 pt-3">
          <h2 className="text-lg font-semibold tracking-tight">maily</h2>
        </div>
        <nav
          aria-label="Folders"
          className="min-h-16 flex-1 overflow-y-auto overscroll-contain pb-2 no-scrollbar"
        >
          {/* Cross-account merged views; only meaningful with more than one account. */}
          {accounts.length > 1 && (
            <UnifiedFolders
              accountIds={accounts.map((a) => a.id)}
              collapsed={isCollapsed(UNIFIED_KEY, true)}
              onToggleCollapse={() => toggleCollapse(UNIFIED_KEY, isCollapsed(UNIFIED_KEY, true))}
              selectedFolderId={selectedFolderId}
              onSelect={(f) => {
                onSelect(f);
                onClose();
              }}
            />
          )}
          {accounts.map((a) => (
            <AccountFolders
              key={a.id}
              account={a}
              drawerOpen={open}
              collapsed={isCollapsed(a.id, collapseAccountsByDefault)}
              onToggleCollapse={() =>
                toggleCollapse(a.id, isCollapsed(a.id, collapseAccountsByDefault))
              }
              selectedFolderId={selectedFolderId}
              onSelect={(f) => {
                onSelect(f);
                onClose();
              }}
            />
          ))}
        </nav>
        {/* Pinned utilities. Capped at half the drawer so the folder list keeps room on
            a short landscape screen or with a large system font; past that cap the
            footer scrolls by itself. The bottom padding sits on this non-scrolling
            wrapper (not inside the scroller, where WebViews drop block-end padding),
            so the last row always ends above the navigation bar. */}
        <div className="flex max-h-[50%] shrink-0 flex-col border-t border-border pb-[calc(0.5rem+var(--app-safe-area-bottom))]">
          <div className="min-h-0 overflow-y-auto overscroll-contain pt-1.5 no-scrollbar">
            <UtilityLink to="/contacts" icon={UsersIcon} label="Contacts" onClose={onClose} />
            <UtilityLink to="/cleanup" icon={SparklesIcon} label="Cleanup" onClose={onClose} />
            <UtilityLink to="/outbox" icon={ClockIcon} label="Outbox" onClose={onClose} />
            <UtilityLink to="/settings" icon={SettingsIcon} label="Settings" onClose={onClose} />
            <button onClick={logout} className={TARGET_TOP}>
              <span className={`${PILL} ${PILL_IDLE}`}>
                <LockIcon className="size-5 shrink-0 opacity-70" />
                <span className="truncate">Lock</span>
              </span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
