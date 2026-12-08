import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { DataSource } from 'typeorm';
import { requestIdOf } from '../common/request-id';

/**
 * Records every /v1 request made with a merchant's API key (Section 11): method, path, status and
 * duration only. Never the body or the query string, which may hold card data or emails.
 * The insert runs after the response has been sent, so it adds no latency, and a failure to
 * log never fails the request.
 */
export function apiRequestLogger(dataSource: DataSource) {
  const logger = new Logger('ApiRequestLog');
  return (req: Request, res: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      // Only API-key traffic: unauthenticated requests have no merchant to show them to, and
      // the dashboard's own calls are not the integration traffic this log is for.
      if (req.auth?.via !== 'api_key') return;
      const merchantId = req.auth.merchantId;
      const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
      dataSource
        .query(
          `INSERT INTO api_request_logs (merchant_id, request_id, method, path, status, duration_ms)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            merchantId,
            requestIdOf(req),
            req.method,
            req.originalUrl.split('?')[0],
            res.statusCode,
            durationMs,
          ],
        )
        .catch((err: unknown) => logger.warn({ err }, 'Could not write the API request log'));
    });
    next();
  };
}
