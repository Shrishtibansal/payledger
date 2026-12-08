import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { inTransaction } from '../common/db/transaction';
import { APP_CONFIG, AppConfig } from '../config/env';
import { postWebhook, SendResult } from './http-sender';
import { MAX_ATTEMPTS, nextRetryDelayMs } from './retry-schedule';
import { SIGNATURE_HEADER, signatureHeader } from './signature';

interface DueDelivery {
  id: string;
  attempt_count: number;
  url: string;
  secret: string;
  payload: unknown;
  event_id: string;
}

/** How long a worker owns a delivery while sending it (longer than the 5 s HTTP timeout). */
const LEASE_SECONDS = 60;

export type DeliveryResultHook = (result: 'succeeded' | 'failed' | 'dead') => void;

/**
 * The webhook worker (Section 8). At-least-once: a delivery may be sent more than once (e.g. we
 * crash after the receiver answered but before we saved that), and deliveries of different
 * events may arrive out of order. Receivers de-duplicate on the event id.
 */
@Injectable()
export class WebhookDispatcher {
  private readonly logger = new Logger(WebhookDispatcher.name);
  private readonly resultHooks: DeliveryResultHook[] = [];

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onResult(hook: DeliveryResultHook): void {
    this.resultHooks.push(hook);
  }

  /**
   * One pass: claim up to `limit` due deliveries, send them, record the results.
   *
   * Claiming uses FOR UPDATE SKIP LOCKED plus a short lease (locked_until): two workers running
   * this at the same moment skip each other's rows, so a delivery is never sent by both.
   * The claim transaction commits BEFORE any HTTP call, so no transaction waits on the network.
   */
  async runOnce(limit = 20): Promise<number> {
    const due = await inTransaction(this.dataSource, async (m) => {
      const rows: DueDelivery[] = await m.query(
        `SELECT d.id, d.attempt_count, d.event_id, e.url, e.secret, ev.payload
           FROM webhook_deliveries d
           JOIN webhook_endpoints e ON e.id = d.endpoint_id
           JOIN events ev ON ev.id = d.event_id
          WHERE d.status IN ('pending', 'failed') AND d.next_attempt_at <= now()
            AND (d.locked_until IS NULL OR d.locked_until < now())
          ORDER BY d.next_attempt_at
          LIMIT $1
          FOR UPDATE OF d SKIP LOCKED`,
        [limit],
      );
      if (rows.length > 0) {
        await m.query(
          `UPDATE webhook_deliveries SET locked_until = now() + interval '${LEASE_SECONDS} seconds'
            WHERE id = ANY($1::uuid[])`,
          [rows.map((r) => r.id)],
        );
      }
      return rows;
    });

    await Promise.all(due.map((d) => this.deliver(d)));
    return due.length;
  }

  private async deliver(d: DueDelivery): Promise<void> {
    const rawBody = JSON.stringify(d.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    let result: SendResult;
    try {
      result = await postWebhook(
        new URL(d.url),
        rawBody,
        {
          [SIGNATURE_HEADER]: signatureHeader(d.secret, rawBody, timestamp),
          'PayLedger-Event-Id': d.event_id,
        },
        {
          timeoutMs: this.config.webhookTimeoutMs,
          allowPrivate: this.config.allowPrivateWebhookUrls,
        },
      );
    } catch (err) {
      result = { ok: false, status: null, body: null, error: (err as Error).message };
    }

    const attempts = d.attempt_count + 1;
    let status: 'succeeded' | 'failed' | 'dead';
    let delayMs: number | null = null;
    if (result.ok) {
      status = 'succeeded';
    } else {
      delayMs = nextRetryDelayMs(attempts);
      status = delayMs === null || attempts >= MAX_ATTEMPTS ? 'dead' : 'failed';
    }

    await this.dataSource.query(
      `UPDATE webhook_deliveries
          SET status = $2, attempt_count = $3, last_attempt_at = now(),
              next_attempt_at = CASE WHEN $4::bigint IS NULL THEN NULL
                                     ELSE now() + ($4::bigint * interval '1 millisecond') END,
              last_response_status = $5, last_response_body = $6, last_error = $7, locked_until = NULL
        WHERE id = $1`,
      [d.id, status, attempts, delayMs, result.status, result.body, result.error],
    );
    if (status !== 'succeeded') {
      this.logger.warn(
        { delivery: d.id, attempts, status, error: result.error, http_status: result.status },
        'Webhook delivery failed',
      );
    }
    for (const hook of this.resultHooks) hook(status);
  }
}
