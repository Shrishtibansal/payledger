export const ACCOUNT_TYPES = ['asset', 'liability', 'revenue', 'expense', 'equity'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export type Direction = 'debit' | 'credit';
export type LedgerTransactionType = 'capture' | 'refund' | 'payout' | 'reversal';

/** The well-known accounts (Section 5.2). */
export const ACCOUNT_CODES = {
  platformCash: 'platform_cash', // asset: money the platform holds
  platformFeeRevenue: 'platform_fee_revenue', // revenue: fees the platform earned
  merchantPayable: 'merchant_payable', // liability: what the platform owes a merchant
} as const;

/**
 * Normal balance side. An asset or expense GROWS with debits; a liability, revenue or equity
 * account GROWS with credits. Balances are stored as signed numbers in the normal direction,
 * so "merchant_payable = 9680" means the platform owes the merchant 96.80.
 */
export function normalSide(type: AccountType): Direction {
  return type === 'asset' || type === 'expense' ? 'debit' : 'credit';
}

/** How an entry changes the stored (normal-direction) balance of its account. */
export function balanceDelta(type: AccountType, direction: Direction, amount: bigint): bigint {
  return direction === normalSide(type) ? amount : -amount;
}
