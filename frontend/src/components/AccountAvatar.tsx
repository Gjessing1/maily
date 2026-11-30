import type { AccountDto } from '@maily/shared';
import { avatarHue, initials, tonalHue } from '../ui/format';

/** What an account is called: its configured display name, else its address. */
export function accountName(account: AccountDto): string {
  return account.displayName?.trim() || account.email;
}

/** Who hosts the mailbox, for people: "Gmail", or the address's domain for IMAP. */
export function providerLabel(account: AccountDto): string {
  if (account.provider === 'gmail') return 'Gmail';
  return account.email.split('@')[1] || 'IMAP';
}

/**
 * The secondary line under an account's name. Never repeats what the first line shows:
 * a named account adds its address, an unnamed one (already titled by its address)
 * adds only the provider.
 */
export function accountDetail(account: AccountDto): string {
  return account.displayName?.trim()
    ? `${account.email} · ${providerLabel(account)}`
    : providerLabel(account);
}

/**
 * Round tonal avatar for an account. Hue is keyed by address — the same seed the
 * message list uses for its per-account tint, so an account keeps one colour everywhere.
 */
export function AccountAvatar({ account, size = 40 }: { account: AccountDto; size?: number }) {
  return (
    <span
      className="tonal-avatar flex shrink-0 items-center justify-center rounded-full font-medium"
      style={{
        ...tonalHue(avatarHue(account.email)),
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
      }}
      aria-hidden="true"
    >
      {initials(account.displayName, account.email)}
    </span>
  );
}
