import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MessageDto } from '@maily/shared';
import type { SwipeAction } from '../state/prefs';
import { avatarHue, initials, senderName, shortDate, tonalHue } from '../ui/format';
import { CheckIcon, MailIcon, MailOpenIcon, PaperclipIcon, StarIcon, TrashIcon } from '../ui/icons';

/** Swipe past this many px (on release) commits the action; travel is clamped. */
const SWIPE_COMMIT = 96;
const SWIPE_MAX = 120;
/** Press-and-hold this long (without moving) enters multi-select mode. */
const LONG_PRESS_MS = 450;
// Whether the primary pointer can hover (mouse/trackpad). Touch tablets are wide but
// can't hover, so they keep the touch row layout instead of hover-revealed actions.
const CAN_HOVER =
  typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** Background colour + icon shown behind the row while swiping in a given direction. */
function swipeReveal(action: SwipeAction, seen: boolean) {
  if (action === 'delete')
    return { bg: 'bg-danger text-white', icon: <TrashIcon className="size-5" /> };
  if (action === 'read')
    return {
      bg: 'bg-accent text-on-accent',
      icon: seen ? <MailIcon className="size-5" /> : <MailOpenIcon className="size-5" />,
    };
  return null;
}

export function MessageRow({
  message,
  onDelete,
  onToggleRead,
  onToggleFlag,
  swipeRight = 'read',
  swipeLeft = 'delete',
  to,
  selected = false,
  selectionMode = false,
  checked = false,
  isWide = false,
  readOnly = false,
  onEnterSelect,
  onToggleSelect,
  onContextMenu: onContextMenuOpen,
  showRecipient = false,
  accountTag,
  threadCount,
  displayName,
}: {
  message: MessageDto;
  onDelete?: (id: string) => void;
  /** Toggle read/unread from the list. Receives the desired `seen`. */
  onToggleRead?: (id: string, seen: boolean) => void;
  /** Toggle star/flag from the list. Receives the desired `flagged`. */
  onToggleFlag?: (id: string, flagged: boolean) => void;
  /** Action committed on a right (left→right) swipe. */
  swipeRight?: SwipeAction;
  /** Action committed on a left (right→left) swipe. */
  swipeLeft?: SwipeAction;
  /** Link target; defaults to the full-screen reader. Split mode points at a query param. */
  to?: string;
  /** Highlight as the currently open message (split reading pane). */
  selected?: boolean;
  /** Whether the list is in multi-select mode (tap toggles instead of opening). */
  selectionMode?: boolean;
  /** Whether this row is currently selected (multi-select). */
  checked?: boolean;
  /** Wide (desktop) layout: keep the read/unread toggle alongside the star. */
  isWide?: boolean;
  /** Offline cached-mail mode: navigation works, mutation/select affordances do not. */
  readOnly?: boolean;
  /** Long-press (mobile) handler to enter multi-select mode. */
  onEnterSelect?: (id: string) => void;
  /** Toggle this row's selection (also enters selection mode from empty). */
  onToggleSelect?: (id: string) => void;
  /** Right-click (desktop) opens the action context menu at the cursor. */
  onContextMenu?: (id: string, x: number, y: number) => void;
  /** Outgoing folders (Sent): show the To recipient instead of the From sender. */
  showRecipient?: boolean;
  /** Unified-inbox source-account badge (coloured label pill); omitted elsewhere. */
  accountTag?: { label: string; hue: number };
  /** Conversation size — renders a "N" pill beside the name when > 1. */
  threadCount?: number;
  /** Override the computed party name (e.g. a conversation's participant list). */
  displayName?: string;
}) {
  // In outgoing folders the sender is always the account owner, so the useful
  // identity is the recipient. Fall back to the sender when there are no parsed
  // recipients (older pre-migration mail, or a draft with no To yet).
  const recipients = showRecipient ? (message.to ?? []) : [];
  const recipient = recipients[0];
  const extraRecipients = recipients.length - 1;
  const partyName = recipient ? recipient.name : message.fromName;
  const partyAddress = recipient ? recipient.address : message.fromAddress;
  const baseName = senderName(partyName, partyAddress);
  const name = displayName ?? (extraRecipients > 0 ? `${baseName} +${extraRecipients}` : baseName);
  const hue = avatarHue(partyAddress ?? baseName);
  const hasAttachment = message.attachments.some((a) => !a.isInline);

  // Resolve each configured direction down to "is it actually firable here".
  // A 'read'/'delete' action only counts when its handler is wired. Swipe is
  // suppressed entirely in selection mode (taps toggle selection instead).
  const canFire = (action: SwipeAction) =>
    !readOnly && ((action === 'read' && !!onToggleRead) || (action === 'delete' && !!onDelete));
  const rightLive = !selectionMode && canFire(swipeRight);
  const leftLive = !selectionMode && canFire(swipeLeft);

  const [dx, setDx] = useState(0);
  const startX = useRef<number | null>(null);
  const startY = useRef(0);
  const swiping = useRef(false);
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);

  function fire(action: SwipeAction) {
    if (action === 'read') onToggleRead?.(message.id, !message.seen);
    else if (action === 'delete') onDelete?.(message.id);
  }

  function cancelLongPress() {
    if (longPress.current) {
      clearTimeout(longPress.current);
      longPress.current = null;
    }
  }

  function onTouchStart(e: React.TouchEvent) {
    startX.current = e.touches[0]!.clientX;
    startY.current = e.touches[0]!.clientY;
    swiping.current = false;
    // Arm long-press only outside selection mode; movement/lift cancels it.
    if (onEnterSelect && !selectionMode && !readOnly) {
      cancelLongPress();
      longPress.current = setTimeout(() => {
        longPress.current = null;
        swiping.current = true; // suppress the trailing click/navigation
        onEnterSelect(message.id);
      }, LONG_PRESS_MS);
    }
  }

  function onTouchMove(e: React.TouchEvent) {
    if (startX.current === null) return;
    // Vertical travel is a scroll or a pull-to-refresh, not a hold — cancel the
    // long-press so those gestures can't drop the list into selection mode. It is
    // deliberately not treated as a swipe: the browser already suppresses the click.
    if (Math.abs(e.touches[0]!.clientY - startY.current) > 6) cancelLongPress();
    let delta = e.touches[0]!.clientX - startX.current;
    // Suppress a direction whose action is disabled/unwired so the row doesn't
    // slide into a no-op. Right swipe → swipeRight; left swipe → swipeLeft.
    if (delta > 0 && !rightLive) delta = 0;
    if (delta < 0 && !leftLive) delta = 0;
    if (Math.abs(delta) > 6) {
      swiping.current = true;
      cancelLongPress(); // a drag is a swipe, not a hold
    }
    setDx(Math.max(Math.min(delta, SWIPE_MAX), -SWIPE_MAX));
  }

  function onTouchEnd() {
    cancelLongPress();
    if (dx >= SWIPE_COMMIT && rightLive) fire(swipeRight);
    else if (dx <= -SWIPE_COMMIT && leftLive) fire(swipeLeft);
    setDx(0);
    startX.current = null;
  }

  // Tap behaviour: swallow the click that trails a swipe or the long-press that
  // just entered selection mode (else it would immediately toggle the row back
  // off); otherwise, in selection mode a tap toggles this row (no navigation).
  function onClick(e: React.MouseEvent) {
    if (swiping.current) {
      e.preventDefault();
      swiping.current = false;
      return;
    }
    if (selectionMode) {
      e.preventDefault();
      onToggleSelect?.(message.id);
    }
  }

  // Desktop: right-click opens the action context menu at the cursor.
  function onContextMenu(e: React.MouseEvent) {
    if (onContextMenuOpen) {
      e.preventDefault();
      onContextMenuOpen(message.id, e.clientX, e.clientY);
    }
  }

  // Clicking the avatar selects the row (Gmail-style) instead of opening it —
  // entering selection mode from empty. preventDefault stops the Link navigating.
  function onAvatarClick(e: React.MouseEvent) {
    if (!onToggleSelect || readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    onToggleSelect(message.id);
  }

  // Right swipe reveals from the left edge; left swipe reveals from the right edge.
  // Only mounted while the row is actually displaced: at rest they'd sit under the row
  // and bleed through as coloured slivers wherever its height lands on a fractional
  // device pixel.
  const rightReveal = rightLive && dx > 0 ? swipeReveal(swipeRight, message.seen) : null;
  const leftReveal = leftLive && dx < 0 ? swipeReveal(swipeLeft, message.seen) : null;

  // Pointer (mouse) layouts group every row action on the right and swap them in for
  // the account label + timestamp on hover or keyboard focus. Both sets share one grid
  // cell sized to the wider of the two, so the swap never moves the sender name. Touch
  // devices (phones and tablets) have no hover: they keep the always-visible star
  // toggle and use swipe gestures for read/delete.
  //
  // Hit-testing, not just looks: any opacity below 1 gives an element its own stacking
  // context, which paints it ABOVE a plain sibling in the same cell. Faded to 0, the
  // concealed label would still sit on top of the actions and swallow their clicks
  // (they fell through to the row link and just opened the message). So the actions
  // layer is explicitly stacked on top, and the hidden label stops taking pointer events.
  const hoverActions = isWide && CAN_HOVER && !readOnly && !selectionMode;
  const reveal =
    'relative z-[1] pointer-events-none opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-has-[:focus-visible]:pointer-events-auto group-has-[:focus-visible]:opacity-100';
  const conceal =
    'transition-opacity group-hover:pointer-events-none group-hover:opacity-0 group-has-[:focus-visible]:pointer-events-none group-has-[:focus-visible]:opacity-0';

  const accountChip = accountTag && (
    <span
      className="tonal-chip max-w-[28vw] truncate rounded-full px-1 text-[10px] font-medium leading-4"
      style={tonalHue(accountTag.hue)}
      title={accountTag.label}
    >
      {accountTag.label}
    </span>
  );
  // Fixed-width column (fits "28.11.25") so dates right-align in one line down the
  // list whatever their format.
  const dateLabel = (
    <span
      className={`min-w-12 whitespace-nowrap text-right text-xs tabular-nums ${message.seen ? 'text-muted' : 'text-unread'}`}
    >
      {shortDate(message.receivedAt ?? message.sentAt)}
    </span>
  );
  // Rendered as role="button" spans (not <button>) so they stay valid inside the row's
  // <Link> anchor — the avatar uses the same pattern.
  const starToggle = onToggleFlag && (
    <span
      role="button"
      tabIndex={0}
      aria-label={message.flagged ? 'Unstar' : 'Star'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggleFlag(message.id, !message.flagged);
      }}
      className="cursor-pointer rounded p-0.5 transition-colors active:bg-surface-2"
    >
      {/* Unstarred outline is dimmed so the filled accent star stands out. */}
      <StarIcon
        className={`size-5 ${message.flagged ? 'text-accent' : 'text-faint/55'}`}
        fill={message.flagged ? 'currentColor' : 'none'}
      />
    </span>
  );

  return (
    <div className="group relative overflow-hidden">
      {rightReveal && (
        <div
          className={`absolute inset-y-0 left-0 flex items-center gap-1.5 px-5 ${rightReveal.bg}`}
        >
          {rightReveal.icon}
        </div>
      )}
      {leftReveal && (
        <div
          className={`absolute inset-y-0 right-0 flex items-center gap-1.5 px-5 ${leftReveal.bg}`}
        >
          {leftReveal.icon}
        </div>
      )}
      <div
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        style={{
          transform: `translateX(${dx}px)`,
          transition: dx === 0 ? 'transform 0.2s' : 'none',
        }}
        className="flex items-stretch bg-bg"
      >
        <Link
          to={to ?? `/m/${message.id}`}
          onClick={onClick}
          onContextMenu={onContextMenu}
          // The divider is inset to start under the text column (px-4 + 36px avatar +
          // gap), so rows read as a list without a full-bleed rule cutting the avatars.
          // Unread rows get a full-bleed, square-edged tint (bg-unread-row) so they
          // stand out while scrolling without breaking the continuous list.
          className={`relative flex min-w-0 flex-1 items-start gap-3 px-4 py-2.5 transition-colors after:absolute after:bottom-0 after:left-16 after:right-0 after:h-px after:bg-border/45 active:bg-surface-2 ${
            checked
              ? 'bg-accent-soft'
              : selected
                ? 'bg-selected-row'
                : message.seen
                  ? ''
                  : 'bg-unread-row'
          }`}
        >
          {checked ? (
            <div
              role="checkbox"
              aria-checked={checked}
              aria-label="Deselect"
              onClick={onAvatarClick}
              className="mt-0.5 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-accent bg-accent text-on-accent transition-colors"
            >
              <CheckIcon className="size-5" />
            </div>
          ) : (
            <div
              role="button"
              aria-label="Select message"
              onClick={onAvatarClick}
              className="tonal-avatar group/avatar relative mt-0.5 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold"
              style={tonalHue(hue)}
            >
              <span className="transition-opacity group-hover/avatar:opacity-0">
                {initials(partyName, partyAddress)}
              </span>
              {/* Hover (desktop) reveals a checkbox affordance over the avatar. */}
              <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/25 text-white opacity-0 transition-opacity group-hover/avatar:opacity-100">
                <CheckIcon className="size-5" />
              </span>
              {/* Unread dot as a status badge on the avatar's bottom-right, so it takes
                  no text width and sender, subject and preview share one left edge.
                  The ring matches the row fill to cut it cleanly out of the avatar. */}
              {!message.seen && (
                <span
                  className={`absolute -bottom-px -right-px size-2.5 rounded-full bg-unread ring-2 ${
                    selected ? 'ring-selected-row' : 'ring-unread-row'
                  }`}
                />
              )}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex h-6 items-center gap-2">
              <span
                className={`truncate text-[15px] leading-6 ${message.seen ? 'text-fg' : 'font-semibold text-fg'}`}
              >
                {name}
              </span>
              {threadCount != null && threadCount > 1 && (
                <span className="shrink-0 text-xs font-medium tabular-nums text-faint">
                  {threadCount}
                </span>
              )}
              {hoverActions ? (
                <span className="ml-auto grid shrink-0 items-center justify-items-end">
                  <span className={`flex items-center gap-1.5 [grid-area:1/1] ${conceal}`}>
                    {accountChip}
                    {message.flagged && (
                      <span className="p-0.5">
                        <StarIcon className="size-5 text-accent" fill="currentColor" />
                      </span>
                    )}
                    {dateLabel}
                  </span>
                  <span className={`flex items-center gap-1 [grid-area:1/1] ${reveal}`}>
                    {onToggleRead && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={message.seen ? 'Mark as unread' : 'Mark as read'}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onToggleRead(message.id, !message.seen);
                        }}
                        className="cursor-pointer rounded p-0.5 text-faint transition-colors hover:text-fg active:bg-surface-2"
                      >
                        {message.seen ? (
                          <MailIcon className="size-5" />
                        ) : (
                          <MailOpenIcon className="size-5 text-accent" />
                        )}
                      </span>
                    )}
                    {onDelete && (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label="Delete"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onDelete(message.id);
                        }}
                        className="cursor-pointer rounded p-0.5 text-faint transition-colors hover:text-danger active:bg-surface-2"
                      >
                        <TrashIcon className="size-5" />
                      </span>
                    )}
                    {starToggle}
                  </span>
                </span>
              ) : (
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {/* Badge sits left of the star so its varying width never shifts the
                      star: star + fixed-width date form a stable right-hand column. */}
                  {accountChip}
                  {!readOnly && !selectionMode && starToggle}
                  {dateLabel}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {/* A step below the sender: medium (not semibold) when unread, regular and
                  toned down when read, so the name still leads. */}
              <span
                className={`truncate text-sm leading-5 ${message.seen ? 'text-fg/75' : 'font-medium text-fg/90'}`}
              >
                {message.subject || '(no subject)'}
              </span>
              {/* Detached-to-local marker: this message no longer exists on the mail
                  provider — this server is its only copy. */}
              {message.localOnly && (
                <span
                  className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-faint"
                  title="Stored on this server only — no longer on the mail provider"
                >
                  Local
                </span>
              )}
              {/* Inline flag indicator only where there's no trailing star toggle
                  (e.g. search results); the toggle already shows state otherwise. */}
              {message.flagged && (!onToggleFlag || readOnly) && (
                <StarIcon className="size-3.5 shrink-0 text-accent" fill="currentColor" />
              )}
              {hasAttachment && <PaperclipIcon className="size-3.5 shrink-0 text-faint" />}
            </div>

            {message.snippet && (
              <p className="line-clamp-1 text-sm leading-5 text-muted">{message.snippet}</p>
            )}
          </div>
        </Link>
      </div>
    </div>
  );
}
