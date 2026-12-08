import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signatures (Section 8). This file has no dependencies on the rest of the app, so a
 * receiver can copy it as-is.
 *
 *   PayLedger-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * The timestamp is inside the signed string, so an attacker cannot replay an old delivery with
 * a fresh timestamp; the receiver rejects timestamps older than the tolerance.
 */
export const SIGNATURE_HEADER = 'PayLedger-Signature';

export function computeSignature(secret: string, timestamp: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function signatureHeader(secret: string, rawBody: string, timestamp: number): string {
  return `t=${timestamp},v1=${computeSignature(secret, timestamp, rawBody)}`;
}

export class WebhookSignatureError extends Error {
  override name = 'WebhookSignatureError';
}

/**
 * Verification helper for receivers. Pass the RAW request body (not re-serialised JSON: any
 * whitespace difference changes the HMAC). Throws WebhookSignatureError, returns true if valid.
 */
export function verifyWebhookSignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
  options: { toleranceSeconds?: number; now?: number } = {},
): true {
  if (!header) throw new WebhookSignatureError('Missing signature header');
  const parts = new Map<string, string[]>();
  for (const item of header.split(',')) {
    const [key, value] = item.split('=', 2);
    if (key && value) parts.set(key.trim(), [...(parts.get(key.trim()) ?? []), value.trim()]);
  }
  const t = Number(parts.get('t')?.[0]);
  const signatures = parts.get('v1') ?? [];
  if (!Number.isInteger(t) || signatures.length === 0) {
    throw new WebhookSignatureError('Malformed signature header');
  }

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? 300;
  if (Math.abs(now - t) > tolerance) {
    throw new WebhookSignatureError('Timestamp outside the tolerance (possible replay)');
  }

  const expected = Buffer.from(computeSignature(secret, t, rawBody), 'hex');
  // Constant-time comparison: a normal === leaks how many leading characters matched.
  const ok = signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new WebhookSignatureError('Signature does not match');
  return true;
}
