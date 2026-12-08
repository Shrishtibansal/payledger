import { assertBalanced, LedgerInvariantError } from './ledger.service';
import { balanceDelta, normalSide } from './ledger.types';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';

describe('assertBalanced', () => {
  it('accepts equal debits and credits', () => {
    expect(() =>
      assertBalanced([
        { accountId: A, direction: 'debit', amount: 100n },
        { accountId: B, direction: 'credit', amount: 100n },
      ]),
    ).not.toThrow();
  });

  it('rejects an unbalanced posting', () => {
    expect(() =>
      assertBalanced([
        { accountId: A, direction: 'debit', amount: 100n },
        { accountId: B, direction: 'credit', amount: 99n },
      ]),
    ).toThrow(LedgerInvariantError);
  });

  it('rejects fewer than two entries', () => {
    expect(() => assertBalanced([{ accountId: A, direction: 'debit', amount: 100n }])).toThrow(
      /at least two/,
    );
  });

  it('rejects zero and negative amounts', () => {
    for (const amount of [0n, -5n]) {
      expect(() =>
        assertBalanced([
          { accountId: A, direction: 'debit', amount },
          { accountId: B, direction: 'credit', amount },
        ]),
      ).toThrow(/positive/);
    }
  });
});

describe('normal balance side', () => {
  it('assets and expenses grow with debits; the rest with credits', () => {
    expect(normalSide('asset')).toBe('debit');
    expect(normalSide('expense')).toBe('debit');
    expect(normalSide('liability')).toBe('credit');
    expect(normalSide('revenue')).toBe('credit');
    expect(normalSide('equity')).toBe('credit');
    expect(balanceDelta('liability', 'debit', 50n)).toBe(-50n);
    expect(balanceDelta('asset', 'debit', 50n)).toBe(50n);
  });
});
