/** Small presentation helpers shared across list and reader views. */
import type { CSSProperties } from 'react';
import { getPrefs, type DateFormat } from '../state/prefs';

const pad = (n: number): string => String(n).padStart(2, '0');

/** Render a full calendar date per the user's chosen format ('system' = locale). */
function numericDate(d: Date, fmt: DateFormat, opts?: { shortYear?: boolean }): string {
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  const yyyy = d.getFullYear();
  const yy = pad(yyyy % 100);
  switch (fmt) {
    case 'dmy':
      return opts?.shortYear ? `${dd}.${mm}.${yy}` : `${dd}.${mm}.${yyyy}`;
    case 'mdy':
      return opts?.shortYear ? `${mm}/${dd}/${yy}` : `${mm}/${dd}/${yyyy}`;
    case 'ymd':
      return `${yyyy}-${mm}-${dd}`;
    default:
      return d.toLocaleDateString(undefined, {
        year: opts?.shortYear ? '2-digit' : 'numeric',
        month: 'numeric',
        day: 'numeric',
      });
  }
}

/** Compact, relative-ish timestamp for list rows (Apple Mail style). */
export function shortDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  const diffDays = (now.getTime() - d.getTime()) / 86_400_000;
  if (diffDays < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  const fmt = getPrefs().dateFormat;
  if (fmt === 'system' && d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return numericDate(d, fmt, { shortYear: true });
}

/**
 * Compact timestamp for the reader's sender line: only the time for today, "Yesterday" /
 * a weekday (with the time) for the past week, and a plain date beyond that. The full
 * timestamp stays in the expanded header details ({@link fullDate}).
 */
export function readerDate(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  // Calendar days between the two dates (rounded: DST days are 23h/25h long).
  const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return `Yesterday, ${time}`;
  if (days > 1 && days < 7) {
    return `${d.toLocaleDateString(undefined, { weekday: 'short' })}, ${time}`;
  }
  const fmt = getPrefs().dateFormat;
  if (fmt === 'system' && d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return numericDate(d, fmt);
}

/** Full timestamp for the reader header. */
export function fullDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const fmt = getPrefs().dateFormat;
  const time = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (fmt === 'system') {
    return d.toLocaleString(undefined, {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return `${numericDate(d, fmt)} ${time}`;
}

/** Best display name for a sender. */
export function senderName(name: string | null, address: string | null): string {
  return name?.trim() || address || '(unknown sender)';
}

/** Two-letter avatar initials. */
export function initials(name: string | null, address: string | null): string {
  const src = (name?.trim() || address || '?').replace(/[<>"]/g, '');
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

/** Inline style for a `.tonal-avatar` / `.tonal-chip` element of the given hue. */
export function tonalHue(hue: number): CSSProperties {
  return { '--hue': hue } as CSSProperties;
}

/** Deterministic accent for an avatar from a string. */
export function avatarHue(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return h;
}

/** A full date in a specific format — the Settings date-format picker's examples. */
export function formatDateAs(d: Date, fmt: DateFormat): string {
  return numericDate(d, fmt);
}

/** Human-readable byte size, e.g. 1536 → "1.5 KB", 0 → "0 B". */
export function humanBytes(n: number): string {
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
