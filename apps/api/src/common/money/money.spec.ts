import { CURRENCIES, MAX_AMOUNT } from './currency';
import { checkAmount, Money, platformFee } from './money';

describe('Money', () => {
  it('adds and subtracts exactly', () => {
    const a = Money.of(10, 'usd');
    const b = Money.of(20, 'usd');
    expect(a.add(b).amount).toBe(30n);
    expect(a.subtract(b).amount).toBe(-10n);
    expect(a.subtract(b).isNegative()).toBe(true);
  });

  it('never mixes currencies', () => {
    expect(() => Money.of(1, 'usd').add(Money.of(1, 'inr'))).toThrow('Currency mismatch');
    expect(() => Money.of(1, 'usd').compare(Money.of(1, 'jpy'))).toThrow('Currency mismatch');
  });

  it('rejects fractional amounts and unknown currencies', () => {
    expect(() => Money.of(10.5, 'usd')).toThrow('whole minor units');
    expect(() => Money.of(1, 'eur')).toThrow('Unsupported currency');
  });

  it('compares', () => {
    expect(Money.of(5, 'usd').compare(Money.of(6, 'usd'))).toBe(-1);
    expect(Money.of(6, 'usd').compare(Money.of(6, 'usd'))).toBe(0);
    expect(Money.of(7, 'usd').compare(Money.of(6, 'usd'))).toBe(1);
  });

  it('is immutable', () => {
    const a = Money.of(10, 'usd');
    a.add(Money.of(5, 'usd'));
    expect(a.amount).toBe(10n);
  });
});

describe('platformFee', () => {
  it('matches the worked example: 10,000 usd → 320 (290 + 30 flat)', () => {
    expect(platformFee(Money.of(10_000, 'usd')).amount).toBe(320n);
  });

  it('rounds the percentage half up', () => {
    // 500 * 2.9% = 14.5 → 15, plus 30
    expect(platformFee(Money.of(500, 'usd')).amount).toBe(45n);
    // 1,000 * 2.9% = 29 exactly, plus 30
    expect(platformFee(Money.of(1_000, 'usd')).amount).toBe(59n);
    // 517 * 2.9% = 14.993 → 15, plus 30
    expect(platformFee(Money.of(517, 'usd')).amount).toBe(45n);
    // 1,017 * 2.9% = 29.493 → 29, plus 30
    expect(platformFee(Money.of(1_017, 'usd')).amount).toBe(59n);
  });

  it('uses each currency’s flat fee', () => {
    expect(platformFee(Money.of(10_000, 'inr')).amount).toBe(290n + 200n);
    expect(platformFee(Money.of(1_000, 'jpy')).amount).toBe(29n + 30n);
  });

  it('agrees with an exact rational calculation for many amounts', () => {
    for (let amount = 50; amount < 20_000; amount += 37) {
      const exact = (amount * 29) / 1000; // the true 2.9%
      const roundedHalfUp = Math.floor(exact + 0.5);
      expect(platformFee(Money.of(amount, 'usd')).amount).toBe(BigInt(roundedHalfUp) + 30n);
    }
  });

  it('refuses zero or negative amounts', () => {
    expect(() => platformFee(Money.of(0, 'usd'))).toThrow();
  });
});

describe('checkAmount (API boundary)', () => {
  it('accepts whole numbers within limits', () => {
    const r = checkAmount(10_000, 'usd');
    expect(r.ok && r.money.amount).toBe(10_000n);
  });

  it('rejects fractions instead of rounding them', () => {
    expect(checkAmount(100.5, 'usd')).toMatchObject({ ok: false, code: 'amount_invalid' });
  });

  it('rejects strings, NaN, Infinity and unsafe integers', () => {
    for (const bad of ['100', NaN, Infinity, 2 ** 60, null, undefined]) {
      expect(checkAmount(bad, 'usd')).toMatchObject({ ok: false, code: 'amount_invalid' });
    }
  });

  it('enforces each currency minimum and the global maximum', () => {
    expect(checkAmount(49, 'usd')).toMatchObject({ ok: false, code: 'amount_too_small' });
    expect(checkAmount(499, 'inr')).toMatchObject({ ok: false, code: 'amount_too_small' });
    expect(checkAmount(Number(CURRENCIES.inr.minAmount), 'inr').ok).toBe(true);
    expect(checkAmount(Number(MAX_AMOUNT), 'usd').ok).toBe(true);
    expect(checkAmount(Number(MAX_AMOUNT) + 1, 'usd')).toMatchObject({
      ok: false,
      code: 'amount_too_large',
    });
  });

  it('allows a custom minimum (e.g. partial refunds of 1 cent)', () => {
    expect(checkAmount(1, 'usd', { minimum: 1n }).ok).toBe(true);
  });

  it('rejects unsupported currencies', () => {
    expect(checkAmount(100, 'eur')).toMatchObject({ ok: false, code: 'currency_unsupported' });
  });
});
