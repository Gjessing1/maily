/**
 * Shared message-header pieces used by both readers: the single-message view
 * (`Reader`) and each card of the stacked conversation view (`ConversationThread`).
 * Keeping them here means a threaded message exposes exactly the same From/To/Cc
 * disclosure and tappable sender avatar as a standalone one.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EmailAddress, MessageDetailDto } from '@maily/shared';
import { invalidateContactLookup, lookupContact, useContactLookup } from '../state/contactLookup';
import { useBackHandler } from '../state/backButton';
import { OFFLINE_READ_ONLY_MESSAGE, useOnlineStatus } from '../state/connectivity';
import { showNotice } from '../state/undo';
import { ContactEditor } from './ContactEditor';
import { avatarHue, fullDate, initials, tonalHue } from '../ui/format';
import { isPromptableSender } from '../ui/senderPrompt';
import { CopyIcon, PencilIcon, PlusIcon, UsersIcon } from '../ui/icons';

/** `Name <addr>` when we have a display name, else the bare address. */
export const fmtAddr = (a: EmailAddress): string =>
  a.name?.trim() ? `${a.name.trim()} <${a.address}>` : a.address;

export const joinAddrs = (list: EmailAddress[]): string => list.map(fmtAddr).join(', ');

/**
 * "Open this address as a contact": its existing card when the book has one, else the
 * create form seeded with name + address. Returns the trigger and the editor sheet it
 * may render.
 */
function useOpenContact(name: string | null, address: string) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);

  async function open() {
    try {
      const [existing] = await lookupContact(address);
      if (existing) {
        navigate(`/contacts/${encodeURIComponent(existing.uid)}`);
        return;
      }
    } catch {
      // Couldn't reach the book — fall through to the create form.
    }
    setCreating(true);
  }

  const editor = creating ? (
    <ContactEditor
      card={null}
      initialEmail={address}
      initialName={name ?? undefined}
      onClose={() => setCreating(false)}
      onSaved={(uid) => {
        setCreating(false);
        // The lookup is memoised — drop it so the new card is what the next render sees.
        invalidateContactLookup();
        if (uid) navigate(`/contacts/${encodeURIComponent(uid)}`);
      }}
    />
  ) : null;

  return { open, editor };
}

/**
 * Any address in the header as a tap target: a small menu naming the person, with
 * View / Add contact, Email, and Copy address. The trigger is whatever `children` is —
 * the sender avatar, or a name/address pair in the expanded details.
 */
export function AddressMenu({
  address,
  accountId,
  align = 'left',
  className,
  wrapperClassName = 'min-w-0',
  style,
  ariaLabel,
  children,
}: {
  address: EmailAddress;
  /** Account the message arrived on — a new email goes out from the same address. */
  accountId?: string;
  align?: 'left' | 'right';
  className?: string;
  /** Classes for the positioning wrapper (a flex item in the sender row). */
  wrapperClassName?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const online = useOnlineStatus();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useBackHandler(open, close);
  const name = address.name?.trim() || null;
  const contact = useOpenContact(name, address.address);
  // Asked only once the menu is open; unknown (loading/offline) reads as "Add contact",
  // whose handler re-checks the book before creating anything.
  const cards = useContactLookup(open ? address.address : null);
  const known = Boolean(cards?.length);

  const item =
    'flex w-full items-center gap-3 px-4 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-2 active:bg-surface-2';

  return (
    <div className={`relative ${wrapperClassName}`}>
      <button
        type="button"
        onClick={(e) => {
          // Thread cards live inside a collapse/expand toggle — don't fold the message shut.
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className={className}
        style={style}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {children}
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={(e) => {
              e.stopPropagation();
              close();
            }}
          />
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            className={`absolute top-full z-50 mt-1 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-bg py-1 shadow-xl shadow-black/20 ${
              align === 'right' ? 'right-0' : 'left-0'
            }`}
          >
            <div className="border-b border-border px-4 pb-2 pt-1.5">
              {name && <p className="truncate text-sm font-medium text-fg">{name}</p>}
              <p className="break-all text-xs text-faint">{address.address}</p>
            </div>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                close();
                void contact.open();
              }}
            >
              <span className="text-faint">
                {known ? <UsersIcon className="size-4" /> : <PlusIcon className="size-4" />}
              </span>
              {known ? 'View contact' : 'Add contact'}
            </button>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                close();
                if (!online) return showNotice(OFFLINE_READ_ONLY_MESSAGE);
                navigate('/compose', {
                  state: { fresh: true, accountId, to: [fmtAddr(address)] },
                });
              }}
            >
              <span className="text-faint">
                <PencilIcon className="size-4" />
              </span>
              Send email
            </button>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                close();
                navigator.clipboard
                  ?.writeText(address.address)
                  .then(() => showNotice('Address copied'))
                  .catch(() => showNotice('Couldn’t copy to the clipboard'));
              }}
            >
              <span className="text-faint">
                <CopyIcon className="size-4" />
              </span>
              Copy address
            </button>
          </div>
        </>
      )}
      {contact.editor}
    </div>
  );
}

/** One person in the details block: name above address, the pair tappable for actions. */
function AddressLine({ address, accountId }: { address: EmailAddress; accountId: string }) {
  const name = address.name?.trim();
  return (
    <AddressMenu
      address={address}
      accountId={accountId}
      className="-mx-1.5 block max-w-full rounded-md px-1.5 py-0.5 text-left active:bg-surface-2"
    >
      {name && <span className="block break-words font-medium text-fg">{name}</span>}
      <span className={`block break-all ${name ? 'text-faint' : 'text-fg'}`}>
        {address.address}
      </span>
    </AddressMenu>
  );
}

/** One label + list-of-people row in the expanded header block. */
function HeaderField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-10 shrink-0 pt-0.5 text-faint">{label}</dt>
      <dd className="min-w-0 flex-1 space-y-1">{children}</dd>
    </div>
  );
}

/**
 * Quiet "Add contact" under the From address — only for a person-like sender the book
 * doesn't know yet, and only once the lookup has answered (silent offline).
 */
function AddSenderLink({ name, address }: { name: string | null; address: string | null }) {
  const promptable = isPromptableSender(address);
  const cards = useContactLookup(promptable ? address : null);
  const contact = useOpenContact(name, address ?? '');
  if (!promptable || !cards || cards.length > 0) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => void contact.open()}
        className="flex items-center gap-1 px-0 py-0.5 font-medium text-accent active:opacity-70"
      >
        <PlusIcon className="size-3.5" />
        Add contact
      </button>
      {contact.editor}
    </>
  );
}

/**
 * The From/To/Cc/Date block revealed by the header disclosure. The subject is already
 * the reader's headline, so it isn't repeated here.
 */
export function MessageHeaderDetails({ detail }: { detail: MessageDetailDto }) {
  const people = (list: EmailAddress[]) =>
    list.map((a, i) => (
      <AddressLine key={`${a.address}-${i}`} address={a} accountId={detail.accountId} />
    ));
  return (
    <dl className="space-y-2.5 rounded-lg bg-surface px-3 py-2.5 text-xs">
      {detail.fromAddress ? (
        <HeaderField label="From">
          <AddressLine
            address={{ name: detail.fromName, address: detail.fromAddress }}
            accountId={detail.accountId}
          />
          <AddSenderLink name={detail.fromName} address={detail.fromAddress} />
        </HeaderField>
      ) : null}
      {detail.to.length > 0 && <HeaderField label="To">{people(detail.to)}</HeaderField>}
      {detail.cc.length > 0 && <HeaderField label="Cc">{people(detail.cc)}</HeaderField>}
      {detail.bcc && detail.bcc.length > 0 && (
        <HeaderField label="Bcc">{people(detail.bcc)}</HeaderField>
      )}
      <HeaderField label="Date">
        <span className="block pt-0.5 text-fg">{fullDate(detail.sentAt ?? detail.receivedAt)}</span>
      </HeaderField>
    </dl>
  );
}

/**
 * Sender avatar as a tap target: opens the same menu as any address in the details —
 * View / Add contact, Send email, Copy address. With no From address (e.g. a draft) it's
 * a plain, inert avatar.
 */
export function SenderAvatar({
  name,
  address,
  accountId,
  seed,
  className,
}: {
  name: string | null;
  address: string | null;
  accountId?: string;
  /** Fallback hue seed when the message has no From address (e.g. drafts). */
  seed: string;
  className: string;
}) {
  const classes = `tonal-avatar flex shrink-0 items-center justify-center rounded-full font-semibold transition active:scale-95 ${className}`;
  const style = tonalHue(avatarHue(address ?? seed));
  if (!address) {
    return (
      <span className={classes} style={style} aria-hidden>
        {initials(name, address)}
      </span>
    );
  }
  return (
    <AddressMenu
      address={{ name, address }}
      accountId={accountId}
      className={classes}
      wrapperClassName="shrink-0"
      style={style}
      ariaLabel="Sender actions"
    >
      {initials(name, address)}
    </AddressMenu>
  );
}
