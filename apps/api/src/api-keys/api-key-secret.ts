import { createHash, randomBytes } from 'node:crypto';

export const API_KEY_PREFIX = 'sk_test_';
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Base62 of a byte buffer: letters and digits only, so keys survive copy-paste and URLs. */
export function base62(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.toString('hex')}`);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 62n)] + out;
    n /= 62n;
  }
  return out.padStart(43, '0'); // 32 bytes need at most 43 base62 digits
}

/** A new secret key: `sk_test_` + 32 random bytes (256 bits) in base62. */
export function generateApiKey(): string {
  return API_KEY_PREFIX + base62(randomBytes(32));
}

/**
 * Keys are stored as SHA-256, not argon2: they are 256-bit random values, so there is nothing to
 * brute-force, and a fast hash lets every API request find its key with one indexed lookup.
 * (Passwords are low-entropy and human-chosen, so they get slow argon2id.)
 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function looksLikeApiKey(value: string): boolean {
  return (
    value.startsWith(API_KEY_PREFIX) && /^[0-9A-Za-z]{43}$/.test(value.slice(API_KEY_PREFIX.length))
  );
}
