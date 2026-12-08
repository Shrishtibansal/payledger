import { cardBehavior, cardBrand, isExpired, luhnValid, TEST_CARDS } from './cards';

describe('cards', () => {
  it('every documented test card passes Luhn', () => {
    for (const number of Object.keys(TEST_CARDS)) expect(luhnValid(number)).toBe(true);
  });

  it('Luhn rejects typos, letters and wrong lengths', () => {
    expect(luhnValid('4242424242424241')).toBe(false); // last digit changed
    expect(luhnValid('4242424242424224')).toBe(false); // neighbours swapped
    expect(luhnValid('42424242424242a2')).toBe(false);
    expect(luhnValid('42424242424')).toBe(false); // 11 digits
    expect(luhnValid('4'.repeat(20))).toBe(false);
    expect(luhnValid('79927398713')).toBe(false); // valid Luhn but only 11 digits
    expect(luhnValid('378282246310005')).toBe(true); // amex test number
  });

  it('detects the brand from the leading digits', () => {
    expect(cardBrand('4242424242424242')).toBe('visa');
    expect(cardBrand('5555555555554444')).toBe('mastercard');
    expect(cardBrand('2223003122003222')).toBe('mastercard');
    expect(cardBrand('378282246310005')).toBe('amex');
    expect(cardBrand('6011111111111117')).toBe('discover');
    expect(cardBrand('9000000000000000')).toBe('unknown');
  });

  it('maps test cards to their behaviour; other numbers approve', () => {
    expect(cardBehavior('4000000000000002')).toBe('card_declined');
    expect(cardBehavior('4000000000009995')).toBe('insufficient_funds');
    expect(cardBehavior('4000000000000069')).toBe('expired_card');
    expect(cardBehavior('4000000000000119')).toBe('processor_error');
    expect(cardBehavior('6011111111111117')).toBe('approve');
  });

  it('expiry: the card works until the end of its month', () => {
    const now = new Date(Date.UTC(2026, 11, 8)); // December 2026
    expect(isExpired(12, 2026, now)).toBe(false);
    expect(isExpired(11, 2026, now)).toBe(true);
    expect(isExpired(1, 2027, now)).toBe(false);
    expect(isExpired(12, 2025, now)).toBe(true);
  });
});
