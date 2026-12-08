import { signatureHeader, verifyWebhookSignature, WebhookSignatureError } from './signature';

describe('webhook signatures', () => {
  const secret = 'whsec_test';
  const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';
  const now = 1_800_000_000;

  it('verifies a correct signature', () => {
    expect(verifyWebhookSignature(body, signatureHeader(secret, body, now), secret, { now })).toBe(
      true,
    );
  });

  it.each([
    ['a changed body', body.replace('evt_1', 'evt_2'), signatureHeader(secret, body, now), secret],
    ['the wrong secret', body, signatureHeader(secret, body, now), 'whsec_other'],
    ['a missing header', body, undefined, secret],
    ['a malformed header', body, 'garbage', secret],
    ['a non-hex signature', body, `t=${now},v1=zz`, secret],
  ])('rejects %s', (_name, rawBody, header, key) => {
    expect(() => verifyWebhookSignature(rawBody, header, key, { now })).toThrow(
      WebhookSignatureError,
    );
  });

  it('rejects old (replayed) and far-future timestamps', () => {
    const old = signatureHeader(secret, body, now - 301);
    expect(() => verifyWebhookSignature(body, old, secret, { now })).toThrow(/tolerance/);
    const future = signatureHeader(secret, body, now + 301);
    expect(() => verifyWebhookSignature(body, future, secret, { now })).toThrow(/tolerance/);
    expect(
      verifyWebhookSignature(body, signatureHeader(secret, body, now - 299), secret, { now }),
    ).toBe(true);
  });

  it('accepts any of several v1 signatures (secret rotation)', () => {
    const valid = signatureHeader(secret, body, now).split(',v1=')[1];
    expect(
      verifyWebhookSignature(body, `t=${now},v1=${'0'.repeat(64)},v1=${valid}`, secret, { now }),
    ).toBe(true);
  });

  it('a timestamp cannot be swapped without breaking the signature', () => {
    const header = signatureHeader(secret, body, now - 1000);
    const forged = header.replace(`t=${now - 1000}`, `t=${now}`);
    expect(() => verifyWebhookSignature(body, forged, secret, { now })).toThrow(/does not match/);
  });
});
