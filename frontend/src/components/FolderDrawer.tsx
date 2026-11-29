import { useRef, useState, type ComponentType, type SVGProps } from 'react';
import { Link } from 'react-router-dom';
import type { AccountDto, FolderDto, FolderRole } from '@maily/shared';
import { useFolders } from '../state/data';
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

/** Shared shape of every drawer destination: an inset, pill-shaped row (Material 3
 * navigation drawer item). The active one fills with the tonal container. */
const ITEM =
  'mx-3 flex h-12 items-center gap-3 rounded-full px-4 text-left text-[15px] transition-colors';
const ITEM_IDLE = 'text-fg active:bg-surface-3';
const ITEM_ACTIVE = 'bg-tonal font-medium text-on-tonal';

/** A single folder/label row. Every row in a group shares one indent: the group
 * header already says which account it belongs to, so nesting under Inbox only
 * pushed the labels needlessly far right. */
function FolderRow({
  folder,
  selectedFolderId,
  onSelect,
}: {
  folder: FolderDto;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
}) {
  const active = folder.id === selectedFolderId;
  const Icon = iconForFolder(folder);
  return (
    <li>
      <button
        onClick={() => onSelect(folder)}
        aria-current={active ? 'page' : undefined}
        className={`${ITEM} w-[calc(100%-1.5rem)] ${active ? ITEM_ACTIVE : ITEM_IDLE}`}
      >
        <Icon className={`size-5 shrink-0 ${active ? '' : 'opacity-70'}`} />
        <span className="truncate capitalize">{labelForFolder(folder)}</span>
      </button>
    </li>
  );
}

function AccountFolders({
  account,
  collapsed,
  onToggleCollapse,
  selectedFolderId,
  onSelect,
}: {
  account: AccountDto;
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
}) {
  const folders = useFolders(account.id);
  const hidden = usePrefs().hiddenFolderIds;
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
    <div className="relative py-1 before:absolute before:inset-x-7 before:top-0 before:h-px before:bg-border first:before:hidden">
      <button
        onClick={onToggleCollapse}
        aria-expanded={!collapsed}
        className="mx-3 flex h-10 w-[calc(100%-1.5rem)] items-center gap-2 rounded-full px-4 text-left text-sm font-medium text-muted active:bg-surface-3"
      >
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
  collapsed,
  onToggleCollapse,
  selectedFolderId,
  onSelect,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  selectedFolderId: string | undefined;
  onSelect: (f: FolderDto) => void;
}) {
  const inbox = unifiedFolderFor('inbox');
  const rest = [
    unifiedFolderFor('drafts'),
    unifiedFolderFor('sent'),
    archivedFolder(ALL_ACCOUNTS),
    starredFolder(ALL_ACCOUNTS),
    unifiedFolderFor('junk'),
    unifiedFolderFor('trash'),
  ];
  return (
    <div className="relative py-1 before:absolute before:inset-x-7 before:top-0 before:h-px before:bg-border first:before:hidden">
      <button
        onClick={onToggleCollapse}
        aria-expanded={!collapsed}
        className="mx-3 flex h-10 w-[calc(100%-1.5rem)] items-center gap-2 rounded-full px-4 text-left text-sm font-medium text-muted active:bg-surface-3"
      >
        <ChevronDownIcon
          className={`size-3.5 shrink-0 transition-transform ${collapsed ? '-rotate-90' : ''}`}
        />
        <span className="truncate">All accounts</span>
      </button>
      <ul>
        <FolderRow folder={inbox} selectedFolderId={selectedFolderId} onSelect={onSelect} />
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
        // Folders and the app links scroll together, so any number of accounts fits;
        // a trailing spacer (below) clears the Android navigation area.
        className={`safe-top fixed inset-y-0 left-0 z-30 flex w-72 max-w-[80%] flex-col overflow-y-auto overscroll-contain rounded-r-[28px] bg-surface no-scrollbar transition-transform duration-200 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-7 pb-1 pt-3">
          <h2 className="text-lg font-semibold tracking-tight">maily</h2>
        </div>
        <div>
          {/* Cross-account merged views; only meaningful with more than one account. */}
          {accounts.length > 1 && (
            <UnifiedFolders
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
        </div>
        <div className="relative py-1 before:absolute before:inset-x-7 before:top-0 before:h-px before:bg-border">
          <Link to="/contacts" onClick={onClose} className={`${ITEM} ${ITEM_IDLE}`}>
            <UsersIcon className="size-5 opacity-70" />
            Contacts
          </Link>
          <Link to="/cleanup" onClick={onClose} className={`${ITEM} ${ITEM_IDLE}`}>
            <SparklesIcon className="size-5 opacity-70" />
            Cleanup
          </Link>
          <Link to="/outbox" onClick={onClose} className={`${ITEM} ${ITEM_IDLE}`}>
            <ClockIcon className="size-5 opacity-70" />
            Outbox
          </Link>
          <Link to="/settings" onClick={onClose} className={`${ITEM} ${ITEM_IDLE}`}>
            <SettingsIcon className="size-5 opacity-70" />
            Settings
          </Link>
          <button
            onClick={logout}
            className={`${ITEM} w-[calc(100%-1.5rem)] text-danger active:bg-danger/10`}
          >
            <LockIcon className="size-5 opacity-70" />
            Lock
          </button>
        </div>
        {/* A real element rather than padding: block-end padding on a scrolling flex
            column is not reliably part of the scroll range in every WebView. */}
        <div className="h-[calc(0.75rem+var(--app-safe-area-bottom))] shrink-0" aria-hidden />
      </aside>
    </>
  );
}
