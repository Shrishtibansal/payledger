import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { inTransaction } from '../common/db/transaction';
import { ApiError } from '../common/errors/api-error';
import { errorBody } from '../common/errors/error.filter';
import { requestHash } from './canonical-json';

/** Everything that identifies "the same request". */
export interface IdempotentRequest {
  merchantId: string;
  /** The Idempotency-Key header; undefined = no idempotency for this call. */
  key: string | undefined;
  method: string;
  path: string;
  body: unknown;
  requestId: string;
}

export interface Outcome<T> {
  status: number;
  body: T;
  replayed: boolean;
}

type Claim = { kind: 'proceed'; id: string } | { kind: 'replay'; status: number; body: unknown };

/** How long an in_progress key may sit before we assume its process died (Section 5.4, D-021). */
const ABANDONED_AFTER = '60 seconds';

/**
 * Idempotency keys (Section 5.4).
 *
 * The key row is claimed INSIDE the same transaction as the business write:
 *  - INSERT ... ON CONFLICT DO NOTHING. A concurrent request with the same key blocks on the
 *    uncommitted row until the first transaction ends, then sees its committed outcome.
 *  - Inserted → run the work, store the response, commit everything together. A crash means
 *    neither the payment change nor the key exists, so the client's retry simply runs again.
 *  - Exists → different request: 422; still in progress: 409 + Retry-After; done: replay.
 */
@Injectable()
export class IdempotencyService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Runs `work` in one transaction with the key claimed in that same transaction.
   * Business-rule 4xx errors are stored too, so a retry gets the same error; validation errors
   * never reach here (the pipe rejects them first) and 5xx are never stored.
   */
  async run<T>(
    req: IdempotentRequest,
    successStatus: number,
    work: (m: EntityManager) => Promise<T>,
  ): Promise<Outcome<T>> {
    if (!req.key) {
      const body = await inTransaction(this.dataSource, work);
      return { status: successStatus, body, replayed: false };
    }
    try {
      return await inTransaction(this.dataSource, async (m) => {
        const claim = await this.claim(m, req);
        if (claim.kind === 'replay') {
          return { status: claim.status, body: claim.body as T, replayed: true };
        }
        const body = await work(m);
        await this.complete(m, claim.id, successStatus, body);
        return { status: successStatus, body, replayed: false };
      });
    } catch (err) {
      await this.storeBusinessError(req, err);
      throw err;
    }
  }

  /** Step 1 of a multi-transaction operation (confirm): claim inside the caller's transaction. */
  async claim(m: EntityManager, req: IdempotentRequest): Promise<Claim> {
    const hash = requestHash(req.body);
    // Expired keys, and in-progress keys whose process evidently died, are taken over.
    const inserted: { id: string }[] = await m.query(
      `INSERT INTO idempotency_keys (merchant_id, key, request_method, request_path, request_hash, status)
       VALUES ($1, $2, $3, $4, $5, 'in_progress')
       ON CONFLICT ON CONSTRAINT idempotency_keys_merchant_key DO UPDATE
         SET request_method = EXCLUDED.request_method, request_path = EXCLUDED.request_path,
             request_hash = EXCLUDED.request_hash, status = 'in_progress',
             response_status = NULL, response_body = NULL,
             created_at = now(), expires_at = now() + interval '24 hours'
       WHERE idempotency_keys.expires_at < now()
          OR (idempotency_keys.status = 'in_progress'
              AND idempotency_keys.created_at < now() - interval '${ABANDONED_AFTER}'
              AND idempotency_keys.request_hash = EXCLUDED.request_hash)
       RETURNING id`,
      [req.merchantId, req.key, req.method, req.path, hash],
    );
    if (inserted.length === 1) return { kind: 'proceed', id: inserted[0].id };

    const [existing]: {
      request_method: string;
      request_path: string;
      request_hash: string;
      status: 'in_progress' | 'completed';
      response_status: number | null;
      response_body: unknown;
    }[] = await m.query(
      `SELECT request_method, request_path, request_hash, status, response_status, response_body
         FROM idempotency_keys WHERE merchant_id = $1 AND key = $2`,
      [req.merchantId, req.key],
    );
    if (
      existing.request_hash !== hash ||
      existing.request_method !== req.method ||
      existing.request_path !== req.path
    ) {
      throw new ApiError(
        422,
        'idempotency_error',
        'idempotency_key_reuse',
        'This Idempotency-Key was already used with a different request. Use a new key for a new request.',
      );
    }
    if (existing.status === 'in_progress') {
      throw new ApiError(
        409,
        'idempotency_error',
        'request_in_progress',
        'A request with this Idempotency-Key is still being processed. Retry shortly.',
        { headers: { 'Retry-After': '1' } },
      );
    }
    return { kind: 'replay', status: existing.response_status!, body: existing.response_body };
  }

  async complete(m: EntityManager, id: string, status: number, body: unknown): Promise<void> {
    await m.query(
      `UPDATE idempotency_keys SET status = 'completed', response_status = $2, response_body = $3
        WHERE id = $1`,
      [id, status, JSON.stringify(body)],
    );
  }

  /** Gives the key back (unexpected failure after a committed claim), so the client may retry. */
  async release(req: IdempotentRequest): Promise<void> {
    if (!req.key) return;
    await this.dataSource.query(
      `DELETE FROM idempotency_keys WHERE merchant_id = $1 AND key = $2 AND status = 'in_progress'`,
      [req.merchantId, req.key],
    );
  }

  /**
   * The business transaction rolled back (taking the claim with it). If the reason was a
   * business-rule 4xx, record it under the key in a fresh transaction so retries replay it.
   */
  async storeBusinessError(req: IdempotentRequest, err: unknown): Promise<void> {
    if (!req.key || !(err instanceof ApiError)) return;
    if (err.status < 400 || err.status >= 500 || err.type === 'idempotency_error') return;
    try {
      await inTransaction(this.dataSource, async (m) => {
        const claim = await this.claim(m, req);
        if (claim.kind === 'proceed') {
          await this.complete(m, claim.id, err.status, errorBody(err, req.requestId));
        }
      });
    } catch {
      // Someone else claimed the key meanwhile; their outcome wins. The client still gets `err`.
    }
  }

  /** Cleanup job (hourly): expired keys are no longer needed. */
  async deleteExpired(): Promise<number> {
    const [, count]: [unknown, number] = await this.dataSource.query(
      `DELETE FROM idempotency_keys WHERE expires_at < now()`,
    );
    return count;
  }
}
