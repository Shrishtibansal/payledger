import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import { isPrivateAddress, resolvePublicAddress, UnsafeUrlError } from './ssrf';

export interface SendResult {
  ok: boolean;
  status: number | null;
  /** First ~2 KB of the response body, for the dashboard. */
  body: string | null;
  error: string | null;
}

const MAX_BODY_BYTES = 2000; // stays under the 2,048-byte column limit after UTF-8 decoding

/**
 * POSTs a webhook (Section 8): 5 s timeout, redirects are NOT followed (a 3xx is a failure),
 * success = any 2xx. The DNS lookup is our own SSRF-checked one, so the address we connect to
 * is the address we checked.
 */
export function postWebhook(
  url: URL,
  rawBody: string,
  headers: Record<string, string>,
  options: { timeoutMs: number; allowPrivate: boolean },
): Promise<SendResult> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!options.allowPrivate && isIP(host) && isPrivateAddress(host)) {
    return Promise.resolve(failure(new UnsafeUrlError('url points to a private address')));
  }

  const lookup: LookupFunction = (hostname, lookupOptions, callback) => {
    resolvePublicAddress(hostname, options.allowPrivate)
      .then(({ address, family }) => {
        if ((lookupOptions as { all?: boolean }).all) {
          (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(
            null,
            [{ address, family }],
          );
        } else {
          callback(null, address, family);
        }
      })
      .catch((err: Error) => callback(err as NodeJS.ErrnoException, '', 0));
  };

  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    const req = client.request(
      url,
      {
        method: 'POST',
        lookup,
        timeout: options.timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(rawBody),
          'User-Agent': 'PayLedger-Webhooks/1.0',
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          if (size < MAX_BODY_BYTES) chunks.push(chunk);
          size += chunk.length;
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const body = Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString('utf8');
          resolve({
            ok: status >= 200 && status < 300,
            status,
            body,
            error: status >= 300 && status < 400 ? 'Redirects are not followed' : null,
          });
        });
        res.on('error', (err) => resolve(failure(err)));
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Timed out after ${options.timeoutMs} ms`)));
    req.on('error', (err) => resolve(failure(err)));
    req.end(rawBody);
  });
}

function failure(err: Error): SendResult {
  return { ok: false, status: null, body: null, error: err.message.slice(0, 500) };
}
