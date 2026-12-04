import { describe, expect, it } from 'vitest';
import { readerDate } from './format';

const now = new Date(2026, 11, 4, 15, 0); // Fri 4 Dec 2026, 15:00 local
const at = (y: number, m: number, d: number, h = 9, min = 5) =>
  new Date(y, m, d, h, min).toISOString();

describe('readerDate', () => {
  it('shows only the time for today', () => {
    expect(readerDate(at(2026, 11, 4), now)).toMatch(/^09[:.]05$/);
  });

  it('says Yesterday, with the time', () => {
    expect(readerDate(at(2026, 11, 3), now)).toMatch(/^Yesterday, 09[:.]05$/);
  });

  it('uses the weekday within the past week', () => {
    const weekday = new Date(2026, 10, 30).toLocaleDateString(undefined, { weekday: 'short' });
    expect(readerDate(at(2026, 10, 30), now)).toMatch(new RegExp(`^${weekday}, 09[:.]05$`));
  });

  it('falls back to a date beyond a week', () => {
    const out = readerDate(at(2026, 10, 20), now);
    expect(out).not.toMatch(/Yesterday|[:.]05$/);
    expect(out).not.toBe('');
  });

  it('is empty for a missing or invalid date', () => {
    expect(readerDate(null, now)).toBe('');
    expect(readerDate('nope', now)).toBe('');
  });
});
