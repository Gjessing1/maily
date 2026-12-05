/**
 * Width of the message list beside the reading pane, as a share of the split frame.
 * Stored as a fraction (not pixels) so a resized window keeps the same proportion and
 * the two panes stay attached. Kept in localStorage: it is a property of this screen,
 * not of the account, so it doesn't sync with the other preferences.
 */
import { useCallback, useState } from 'react';

const KEY = 'maily.listPaneRatio';
export const DEFAULT_LIST_RATIO = 0.33;

/** Narrowest list, and the narrowest the reading pane may be squeezed to (px). */
export const LIST_MIN_PX = 320;
export const READER_MIN_PX = 384;

function readStored(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v > 0 && v < 1 ? v : DEFAULT_LIST_RATIO;
  } catch {
    return DEFAULT_LIST_RATIO;
  }
}

/** CSS width for the list column: the ratio, held between the two pixel floors. */
export function listPaneWidth(ratio: number): string {
  return `clamp(${LIST_MIN_PX}px, ${(ratio * 100).toFixed(2)}%, calc(100% - ${READER_MIN_PX}px))`;
}

/** Clamp a ratio to what the frame can honour at its current width. */
export function clampRatio(ratio: number, frameWidth: number): number {
  if (frameWidth <= 0) return ratio;
  const min = LIST_MIN_PX / frameWidth;
  const max = Math.max(min, (frameWidth - READER_MIN_PX) / frameWidth);
  return Math.min(max, Math.max(min, ratio));
}

export function useListPaneWidth() {
  const [ratio, setRatio] = useState(readStored);

  /** Persist the current ratio (call when a drag or key press ends). */
  const save = useCallback((value: number) => {
    try {
      if (value === DEFAULT_LIST_RATIO) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(value));
    } catch {
      /* storage unavailable: the width still applies for this session */
    }
  }, []);

  return { ratio, setRatio, save };
}
