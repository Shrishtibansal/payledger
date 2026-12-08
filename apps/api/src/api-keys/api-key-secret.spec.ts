import { base62, generateApiKey, hashApiKey, looksLikeApiKey } from './api-key-secret';

describe('API key secrets', () => {
  it('generates sk_test_ keys of 43 base62 characters, all different', () => {
    const keys = new Set(Array.from({ length: 200 }, generateApiKey));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(looksLikeApiKey(key)).toBe(true);
  });

  it('base62 encodes known values', () => {
    expect(base62(Buffer.from([0]))).toBe('0'.repeat(43));
    expect(base62(Buffer.from([61])).slice(-1)).toBe('z');
    expect(base62(Buffer.from([62])).slice(-2)).toBe('10');
  });

  it('hashes with SHA-256 and rejects lookalikes', () => {
    expect(hashApiKey('sk_test_x')).toMatch(/^[0-9a-f]{64}$/);
    expect(looksLikeApiKey('sk_live_' + 'a'.repeat(43))).toBe(false);
    expect(looksLikeApiKey('sk_test_' + 'a'.repeat(42) + '!')).toBe(false);
  });
});
