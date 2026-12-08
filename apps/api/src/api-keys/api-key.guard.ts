import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import { bearerToken } from '../auth/bearer';
import type { MerchantRole } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { FixedWindowRateLimiter } from '../common/rate-limit/rate-limiter';
import { APP_CONFIG, AppConfig } from '../config/env';
import { hashApiKey, looksLikeApiKey } from './api-key-secret';

interface KeyRow {
  id: string;
  merchant_id: string;
  revoked_at: Date | null;
  last_used_at: Date | null;
  status: string;
  role: MerchantRole;
}

/**
 * Public API (/v1) authentication: `Authorization: Bearer sk_test_...`.
 *
 * 1. Hash the presented key and find it by hash (one indexed lookup; the key itself is never
 *    stored, so a database leak does not leak usable keys).
 * 2. Reject revoked keys and disabled merchants.
 * 3. Apply the per-key rate limit and set the X-RateLimit-* headers.
 * 4. Record last_used_at at most once a minute (no write on every request).
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly limiter: FixedWindowRateLimiter;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.limiter = new FixedWindowRateLimiter(config.rateLimitPerMinute);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const key = bearerToken(req);
    if (!key) {
      throw ApiError.unauthenticated(
        'You did not provide an API key. Use `Authorization: Bearer sk_test_...`.',
      );
    }
    if (!looksLikeApiKey(key)) throw invalidKey(key);

    const [row]: KeyRow[] = await this.dataSource.query(
      `SELECT k.id, k.merchant_id, k.revoked_at, k.last_used_at, m.status, m.role
         FROM api_keys k JOIN merchants m ON m.id = k.merchant_id
        WHERE k.key_hash = $1`,
      [hashApiKey(key)],
    );
    if (!row || row.status !== 'active') throw invalidKey(key);
    if (row.revoked_at) {
      throw new ApiError(
        401,
        'authentication_error',
        'api_key_revoked',
        'This API key has been revoked.',
      );
    }

    req.auth = { merchantId: row.merchant_id, role: row.role, via: 'api_key', apiKeyId: row.id };

    const rate = this.limiter.hit(row.id);
    res.setHeader('X-RateLimit-Limit', String(rate.limit));
    res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      throw new ApiError(
        429,
        'rate_limit_error',
        'rate_limited',
        'Too many requests. Slow down and retry later.',
        {
          headers: { 'Retry-After': String(rate.resetInSeconds) },
        },
      );
    }

    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000) {
      await this.dataSource.query(
        `UPDATE api_keys SET last_used_at = now()
          WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
        [row.id],
      );
    }
    return true;
  }
}

function invalidKey(key: string): ApiError {
  // Show only the end of the key, as Stripe does, so logs and screenshots don't leak it.
  return new ApiError(
    401,
    'authentication_error',
    'api_key_invalid',
    `Invalid API key provided: sk_test_****${key.slice(-4)}`,
  );
}
