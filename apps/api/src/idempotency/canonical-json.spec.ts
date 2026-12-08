import { canonicalJson, requestHash } from './canonical-json';

describe('canonical JSON hashing', () => {
  it('ignores key order at every level but keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[2,1]},"b":1}',
    );
    expect(requestHash({ amount: 100, currency: 'usd' })).toBe(
      requestHash({ currency: 'usd', amount: 100 }),
    );
    expect(requestHash({ list: [1, 2] })).not.toBe(requestHash({ list: [2, 1] }));
  });

  it('distinguishes values and types', () => {
    expect(requestHash({ amount: 100 })).not.toBe(requestHash({ amount: 101 }));
    expect(requestHash({ amount: 100 })).not.toBe(requestHash({ amount: '100' }));
  });

  it('treats a missing body as {} and drops undefined fields', () => {
    expect(requestHash(undefined)).toBe(requestHash({}));
    expect(requestHash({ a: undefined })).toBe(requestHash({}));
  });
});
