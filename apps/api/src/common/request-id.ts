import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Request ids tie one request's log lines, error body and audit rows together.
 *
 * A client may send its own `X-Request-Id` (useful when tracing across services); we accept it
 * only if it is short and plain, so a client cannot inject log-breaking text. Otherwise we make
 * one. The id is always echoed back in the `X-Request-Id` response header.
 */
const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function newRequestId(): string {
  return `req_${randomBytes(12).toString('hex')}`;
}

/** Used as pino-http's genReqId: runs first for every request. */
export function assignRequestId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers['x-request-id'];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  const id = candidate && SAFE_ID.test(candidate) ? candidate : newRequestId();
  res.setHeader('X-Request-Id', id);
  return id;
}

export function requestIdOf(req: unknown): string {
  const id = (req as { id?: unknown })?.id;
  return typeof id === 'string' ? id : 'unknown';
}
