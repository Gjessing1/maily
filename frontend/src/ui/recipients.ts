/** Short "to …" line for the reader's sender header. */
import type { EmailAddress } from '@maily/shared';

/** Given name for a crowded line: first word of the display name, else the address's local part. */
function shortLabel(a: EmailAddress): string {
  const name = a.name?.trim();
  if (name) return name.split(/\s+/)[0]!;
  return a.address.split('@')[0] || a.address;
}

/**
 * "to me", "to Alice Smith", "to me and Alice", "to me, Alice and 3 others".
 *
 * `own` is every address the user's accounts send from; any of them reads as "me" — the
 * match is exact, so it's never a guess. Recipients are To + Cc, de-duplicated. Returns ''
 * when there are none (e.g. Bcc-only delivery), so the caller shows nothing rather than a
 * wrong "to me".
 */
export function recipientSummary(
  to: EmailAddress[],
  cc: EmailAddress[],
  own: Iterable<string>,
): string {
  const mine = new Set([...own].map((a) => a.trim().toLowerCase()));
  const seen = new Set<string>();
  let me = false;
  const others: EmailAddress[] = [];
  for (const a of [...to, ...cc]) {
    const key = a.address.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (mine.has(key)) me = true;
    else others.push(a);
  }

  if (!me && others.length === 0) return '';
  // A lone recipient gets their full name; in a list, given names keep the line short.
  if (!me && others.length === 1) {
    const only = others[0]!;
    return `to ${only.name?.trim() || only.address}`;
  }
  const labels = [...(me ? ['me'] : []), ...others.map(shortLabel)];
  if (labels.length === 1) return `to ${labels[0]}`;
  if (labels.length <= 3) {
    return `to ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  }
  const rest = labels.length - 2;
  return `to ${labels[0]}, ${labels[1]} and ${rest} others`;
}
