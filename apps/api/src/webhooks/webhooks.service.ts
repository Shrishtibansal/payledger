import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { base62 } from '../api-keys/api-key-secret';
import { AuditService } from '../audit/audit.service';
import { actorOf, AuthContext, RequestMeta } from '../common/auth/auth-context';
import { inTransaction } from '../common/db/transaction';
import { ApiError } from '../common/errors/api-error';
import { ListQuery, paginate, toList } from '../common/pagination';
import { APP_CONFIG, AppConfig } from '../config/env';
import { EventPayload } from '../events/event.entity';
import { EventsService } from '../events/events.service';
import { checkWebhookUrl, UnsafeUrlError } from './ssrf';
import { presentDelivery, WebhookDelivery } from './webhook-delivery.entity';
import { presentEndpoint, WebhookEndpoint } from './webhook-endpoint.entity';

export interface EndpointInput {
  url?: string;
  enabled_events?: string[];
  description?: string | null;
  disabled?: boolean;
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly events: EventsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The outbox (Section 8): whenever an event is emitted, add one delivery per subscribed,
   * enabled endpoint IN THE SAME TRANSACTION. The worker sends them later.
   */
  onModuleInit(): void {
    this.events.onEmit(async (m, merchantId, event: EventPayload) => {
      await m.query(
        `INSERT INTO webhook_deliveries (merchant_id, event_id, endpoint_id)
         SELECT merchant_id, $2, id FROM webhook_endpoints
          WHERE merchant_id = $1 AND status = 'enabled' AND deleted_at IS NULL
            AND ($3 = ANY(enabled_events) OR '*' = ANY(enabled_events))`,
        [merchantId, event.id, event.type],
      );
    });
  }

  async create(
    auth: AuthContext,
    input: Required<Pick<EndpointInput, 'url' | 'enabled_events'>> & EndpointInput,
    meta: RequestMeta,
  ) {
    const url = this.safeUrl(input.url);
    // The signing secret is shown ONCE, here.
    const secret = `whsec_${base62(randomBytes(32))}`;
    return inTransaction(this.dataSource, async (m) => {
      const repo = m.getRepository(WebhookEndpoint);
      const endpoint = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          url: url.toString(),
          secret,
          enabledEvents: [...new Set(input.enabled_events)],
          description: input.description ?? null,
          status: input.disabled ? 'disabled' : 'enabled',
          updatedAt: new Date(),
        }),
      );
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'webhook_endpoint.created',
          entityType: 'webhook_endpoint',
          entityId: endpoint.id,
          meta,
        },
        m,
      );
      return { ...presentEndpoint(endpoint), secret };
    });
  }

  async list(auth: AuthContext, query: ListQuery) {
    const qb = this.dataSource
      .getRepository(WebhookEndpoint)
      .createQueryBuilder('w')
      .where('w.merchant_id = :merchantId AND w.deleted_at IS NULL', {
        merchantId: auth.merchantId,
      });
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(rows.map(presentEndpoint), hasMore);
  }

  async get(auth: AuthContext, id: string) {
    return presentEndpoint(await this.find(auth, id));
  }

  async update(auth: AuthContext, id: string, input: EndpointInput, meta: RequestMeta) {
    return inTransaction(this.dataSource, async (m) => {
      const endpoint = await this.find(auth, id);
      if (input.url !== undefined) endpoint.url = this.safeUrl(input.url).toString();
      if (input.enabled_events !== undefined)
        endpoint.enabledEvents = [...new Set(input.enabled_events)];
      if (input.description !== undefined) endpoint.description = input.description;
      if (input.disabled !== undefined) endpoint.status = input.disabled ? 'disabled' : 'enabled';
      endpoint.updatedAt = new Date();
      await m.getRepository(WebhookEndpoint).save(endpoint);
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'webhook_endpoint.updated',
          entityType: 'webhook_endpoint',
          entityId: id,
          meta,
        },
        m,
      );
      return presentEndpoint(endpoint);
    });
  }

  /** Soft delete: pending deliveries to it are stopped, history stays visible. */
  async remove(auth: AuthContext, id: string, meta: RequestMeta) {
    return inTransaction(this.dataSource, async (m) => {
      await this.find(auth, id);
      await m.query(
        `UPDATE webhook_endpoints SET deleted_at = now(), updated_at = now() WHERE id = $1`,
        [id],
      );
      await m.query(
        `UPDATE webhook_deliveries SET status = 'dead', next_attempt_at = NULL,
                last_error = 'Endpoint deleted'
          WHERE endpoint_id = $1 AND status IN ('pending', 'failed')`,
        [id],
      );
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'webhook_endpoint.deleted',
          entityType: 'webhook_endpoint',
          entityId: id,
          meta,
        },
        m,
      );
      return { id, object: 'webhook_endpoint' as const, deleted: true };
    });
  }

  /** "Send test event": a `test.webhook` event delivered to this endpoint only. */
  async sendTest(auth: AuthContext, id: string) {
    const endpoint = await this.find(auth, id);
    return inTransaction(this.dataSource, async (m) => {
      const [{ payload }]: { payload: EventPayload }[] = await m.query(
        `WITH new_id AS (SELECT gen_random_uuid() AS id)
         INSERT INTO events (id, merchant_id, type, payload)
         SELECT id, $1, 'test.webhook', jsonb_build_object(
                  'id', id, 'object', 'event', 'type', 'test.webhook',
                  'created', floor(extract(epoch FROM now()))::bigint,
                  'data', jsonb_build_object('object', jsonb_build_object('message', 'This is a test event from PayLedger (TEST MODE).')))
           FROM new_id RETURNING payload`,
        [auth.merchantId],
      );
      const [delivery]: { id: string }[] = await m.query(
        `INSERT INTO webhook_deliveries (merchant_id, event_id, endpoint_id) VALUES ($1, $2, $3) RETURNING id`,
        [auth.merchantId, payload.id, endpoint.id],
      );
      return { event: payload, delivery: delivery.id };
    });
  }

  async deliveries(auth: AuthContext, endpointId: string, query: ListQuery) {
    await this.find(auth, endpointId, { includeDeleted: true });
    const qb = this.dataSource
      .getRepository(WebhookDelivery)
      .createQueryBuilder('d')
      .where('d.merchant_id = :merchantId AND d.endpoint_id = :endpointId', {
        merchantId: auth.merchantId,
        endpointId,
      });
    const { rows, hasMore } = await paginate(qb, query, auth);
    const types = await this.eventTypes(rows.map((r) => r.eventId));
    return toList(
      rows.map((r) => presentDelivery({ ...r, eventType: types.get(r.eventId) })),
      hasMore,
    );
  }

  /** Manual "Resend": due now, whatever its state (also revives a dead delivery). */
  async retry(auth: AuthContext, deliveryId: string) {
    const [rows]: [{ id: string }[], number] = await this.dataSource.query(
      `UPDATE webhook_deliveries d SET status = 'pending', next_attempt_at = now(), locked_until = NULL
         FROM webhook_endpoints e
        WHERE d.id = $1 AND d.merchant_id = $2 AND e.id = d.endpoint_id AND e.deleted_at IS NULL
        RETURNING d.id`,
      [deliveryId, auth.merchantId],
    );
    if (rows.length === 0) throw ApiError.notFound('webhook_delivery', deliveryId);
    const delivery = await this.dataSource
      .getRepository(WebhookDelivery)
      .findOneByOrFail({ id: deliveryId });
    return presentDelivery(delivery);
  }

  private async eventTypes(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows: { id: string; type: string }[] = await this.dataSource.query(
      `SELECT id, type FROM events WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r.type]));
  }

  private async find(auth: AuthContext, id: string, options: { includeDeleted?: boolean } = {}) {
    const endpoint = await this.dataSource
      .getRepository(WebhookEndpoint)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!endpoint || (endpoint.deletedAt && !options.includeDeleted)) {
      throw ApiError.notFound('webhook_endpoint', id);
    }
    return endpoint;
  }

  private safeUrl(raw: string): URL {
    try {
      return checkWebhookUrl(raw, this.config.allowPrivateWebhookUrls);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw ApiError.invalid('url_invalid', err.message, 'url');
      throw err;
    }
  }
}
