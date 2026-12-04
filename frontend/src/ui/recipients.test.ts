import { describe, expect, it } from 'vitest';
import { recipientSummary } from './recipients';

const me = 'me@example.com';
const a = (address: string, name: string | null = null) => ({ address, name });

describe('recipientSummary', () => {
  it('says "to me" when the user is the only recipient', () => {
    expect(recipientSummary([a('Me@Example.com', 'Lars G')], [], [me])).toBe('to me');
  });

  it('uses the full name for a single other recipient', () => {
    expect(recipientSummary([a('alice@x.io', 'Alice Smith')], [], [me])).toBe('to Alice Smith');
    expect(recipientSummary([a('alice@x.io')], [], [me])).toBe('to alice@x.io');
  });

  it('lists me first, then given names, counting Cc and dropping duplicates', () => {
    expect(recipientSummary([a('alice@x.io', 'Alice Smith'), a(me)], [a('ALICE@x.io')], [me])).toBe(
      'to me and Alice',
    );
    expect(recipientSummary([a('alice@x.io', 'Alice Smith'), a('bob@y.io')], [a(me)], [me])).toBe(
      'to me, Alice and bob',
    );
  });

  it('collapses long lists into a count', () => {
    const to = [a(me), a('a@x.io', 'Ann'), a('b@x.io', 'Ben'), a('c@x.io', 'Cy'), a('d@x.io')];
    expect(recipientSummary(to, [], [me])).toBe('to me, Ann and 3 others');
  });

  it('returns nothing when there are no visible recipients', () => {
    expect(recipientSummary([], [], [me])).toBe('');
  });
});
