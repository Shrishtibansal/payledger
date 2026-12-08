/**
 * Card helpers used by the fake processor and the payment-methods endpoint (Section 9).
 * TEST MODE: only the documented test numbers (and any other Luhn-valid number) are accepted;
 * nothing here ever talks to a real card network.
 */

/** Luhn checksum: catches every single-digit typo and most swapped neighbours. */
export function luhnValid(number: string): boolean {
  if (!/^\d{12,19}$/.test(number)) return false;
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let digit = number.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export type CardBrand = 'visa' | 'mastercard' | 'amex' | 'discover' | 'unknown';

export function cardBrand(number: string): CardBrand {
  if (number.startsWith('4')) return 'visa';
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'mastercard';
  if (/^3[47]/.test(number)) return 'amex';
  if (number.startsWith('6')) return 'discover';
  return 'unknown';
}

export type CardBehavior =
  'approve' | 'card_declined' | 'insufficient_funds' | 'expired_card' | 'processor_error';

/** The deterministic test cards from Section 9. Any other Luhn-valid number approves. */
export const TEST_CARDS: Readonly<Record<string, CardBehavior>> = {
  '4242424242424242': 'approve',
  '5555555555554444': 'approve',
  '4000000000000002': 'card_declined',
  '4000000000009995': 'insufficient_funds',
  '4000000000000069': 'expired_card',
  '4000000000000119': 'processor_error',
};

export function cardBehavior(number: string): CardBehavior {
  return TEST_CARDS[number] ?? 'approve';
}

export const DECLINE_MESSAGES: Readonly<Record<string, string>> = {
  card_declined: 'Your card was declined.',
  insufficient_funds: 'Your card has insufficient funds.',
  expired_card: 'Your card has expired.',
};

/** True if the card's expiry month has already ended. */
export function isExpired(expMonth: number, expYear: number, now = new Date()): boolean {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return expYear < year || (expYear === year && expMonth < month);
}
