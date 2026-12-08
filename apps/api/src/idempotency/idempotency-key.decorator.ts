import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/errors/api-error';
import { requestIdOf } from '../common/request-id';
import type { IdempotentRequest, Outcome } from './idempotency.service';

const PRINTABLE = /^[\x21-\x7e]{1,255}$/; // visible ASCII, no spaces, at most 255

/**
 * Reads the `Idempotency-Key` header into an IdempotentRequest.
 * `@Idempotent({ required: true })` on confirm, refunds and payouts; optional elsewhere.
 */
export const Idempotent = createParamDecorator(
  (options: { required?: boolean } | undefined, ctx: ExecutionContext): IdempotentRequest => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const raw = req.headers['idempotency-key'];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (key === undefined || key === '') {
      if (options?.required) {
        throw ApiError.invalid(
          'idempotency_key_missing',
          'This endpoint moves money and requires an Idempotency-Key header (any unique string, e.g. a UUID).',
          'Idempotency-Key',
        );
      }
    } else if (!PRINTABLE.test(key)) {
      throw ApiError.invalid(
        'idempotency_key_invalid',
        'Idempotency-Key must be 1 to 255 visible ASCII characters.',
        'Idempotency-Key',
      );
    }
    if (!req.auth) throw new Error('@Idempotent() needs an authenticated route');
    return {
      merchantId: req.auth.merchantId,
      key: key || undefined,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      body: req.body,
      requestId: requestIdOf(req),
    };
  },
);

/** Writes an Outcome: its status, and `Idempotent-Replayed: true` when it came from storage. */
export function send<T>(res: Response, outcome: Outcome<T>): T {
  res.status(outcome.status);
  if (outcome.replayed) res.setHeader('Idempotent-Replayed', 'true');
  return outcome.body;
}
