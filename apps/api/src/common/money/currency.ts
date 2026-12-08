/**
 * Supported currencies (Section 5.1).
 *
 * - exponent:  digits after the decimal point. 10000 usd minor units = $100.00; 100 jpy = ¥100.
 * - minAmount: the smallest charge we accept, in minor units (card fees make tiny charges lose money).
 * - flatFee:   the fixed part of the platform fee, in minor units.
 */
export interface CurrencyInfo {
  code: CurrencyCode;
  exponent: number;
  minAmount: bigint;
  flatFee: bigint;
}

export const CURRENCY_CODES = ['usd', 'inr', 'jpy'] as const;
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

export const CURRENCIES: Readonly<Record<CurrencyCode, CurrencyInfo>> = {
  usd: { code: 'usd', exponent: 2, minAmount: 50n, flatFee: 30n },
  inr: { code: 'inr', exponent: 2, minAmount: 500n, flatFee: 200n },
  jpy: { code: 'jpy', exponent: 0, minAmount: 50n, flatFee: 30n },
};

/** Largest amount for a single charge, refund or payout, in minor units. Far below 2^53. */
export const MAX_AMOUNT = 99_999_999n;

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && (CURRENCY_CODES as readonly string[]).includes(value);
}

export function currencyInfo(code: string): CurrencyInfo {
  if (!isCurrencyCode(code)) throw new Error(`Unsupported currency: ${code}`);
  return CURRENCIES[code];
}
