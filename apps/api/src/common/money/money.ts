import { CurrencyCode, currencyInfo, isCurrencyCode, MAX_AMOUNT } from './currency';

/**
 * An amount of money in one currency, in MINOR units (cents, paise, yen), held as a BigInt.
 *
 * Why not `number`? Floating point cannot represent most decimal fractions exactly
 * (0.1 + 0.2 === 0.30000000000000004). Integers of minor units are exact, and BigInt makes it
 * impossible to accidentally divide into a fraction: 7n / 2n === 3n, always explicit.
 *
 * Money is immutable: every operation returns a new value. Mixing currencies throws, because
 * adding dollars to rupees is always a bug.
 */
export class Money {
  private constructor(
    readonly amount: bigint,
    readonly currency: CurrencyCode,
  ) {}

  static of(amount: bigint | number, currency: string): Money {
    if (!isCurrencyCode(currency)) throw new Error(`Unsupported currency: ${currency}`);
    if (typeof amount === 'number' && !Number.isSafeInteger(amount)) {
      throw new Error(`Money amounts must be whole minor units; got ${amount}`);
    }
    return new Money(BigInt(amount), currency);
  }

  static zero(currency: string): Money {
    return Money.of(0n, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amount + other.amount, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amount - other.amount, this.currency);
  }

  /** -1, 0 or 1, like a comparator. */
  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    return this.amount < other.amount ? -1 : this.amount > other.amount ? 1 : 0;
  }

  isNegative(): boolean {
    return this.amount < 0n;
  }

  isZero(): boolean {
    return this.amount === 0n;
  }

  /** For JSON responses. Safe because every amount is capped far below 2^53. */
  toNumber(): number {
    return Number(this.amount);
  }

  toString(): string {
    return `${this.amount} ${this.currency}`;
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new Error(`Currency mismatch: ${this.currency} vs ${other.currency}`);
    }
  }
}

/**
 * Platform fee (Section 5.1): 2.9% rounded half-up, plus the currency's flat fee.
 *
 *   fee = floor((amount * 29 + 500) / 1000) + flat_fee
 *
 * Adding 500 before dividing by 1000 is "round half up" done in integers: 14.5 becomes 15.
 * BigInt division already floors for positive numbers.
 */
export function platformFee(charge: Money): Money {
  if (charge.amount <= 0n) throw new Error('Fees are only charged on positive amounts');
  const { flatFee } = currencyInfo(charge.currency);
  const percentage = (charge.amount * 29n + 500n) / 1000n;
  return Money.of(percentage + flatFee, charge.currency);
}

/** Validation result for an amount that arrived from a client. */
export type AmountCheck =
  | { ok: true; money: Money }
  | {
      ok: false;
      code: 'amount_invalid' | 'amount_too_small' | 'amount_too_large' | 'currency_unsupported';
      message: string;
    };

/**
 * The API boundary: JSON gives us a `number`. It must be a whole number of minor units within
 * the currency's limits. Fractions like 10.5 are rejected (never rounded) — rounding someone's
 * money silently is a bug.
 */
export function checkAmount(
  amount: unknown,
  currency: unknown,
  options: { minimum?: bigint } = {},
): AmountCheck {
  if (!isCurrencyCode(currency)) {
    return {
      ok: false,
      code: 'currency_unsupported',
      message: `Unsupported currency: ${String(currency)}. Use one of usd, inr, jpy.`,
    };
  }
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) {
    return {
      ok: false,
      code: 'amount_invalid',
      message: 'Amount must be a whole number of the smallest currency unit (e.g. cents).',
    };
  }
  const value = BigInt(amount);
  const minimum = options.minimum ?? currencyInfo(currency).minAmount;
  if (value < minimum) {
    return {
      ok: false,
      code: 'amount_too_small',
      message: `Amount must be at least ${minimum} ${currency}.`,
    };
  }
  if (value > MAX_AMOUNT) {
    return {
      ok: false,
      code: 'amount_too_large',
      message: `Amount must be at most ${MAX_AMOUNT} ${currency}.`,
    };
  }
  return { ok: true, money: Money.of(value, currency) };
}
