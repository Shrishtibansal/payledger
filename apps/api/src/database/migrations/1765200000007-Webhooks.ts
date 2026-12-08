import { MigrationInterface, QueryRunner } from 'typeorm';

/** Webhook endpoints and the delivery outbox (Section 8). */
export class Webhooks1765200000007 implements MigrationInterface {
  name = 'Webhooks1765200000007';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE webhook_endpoints (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id    uuid NOT NULL REFERENCES merchants(id),
        url            text NOT NULL,
        secret         text NOT NULL,             -- whsec_...; needed in plain form to sign
        enabled_events text[] NOT NULL CHECK (cardinality(enabled_events) > 0),
        description    text NULL,
        status         text NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled', 'disabled')),
        deleted_at     timestamptz NULL,          -- soft delete: deliveries keep their history
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX webhook_endpoints_merchant ON webhook_endpoints (merchant_id, created_at DESC)`,
    );

    await q.query(`
      CREATE TABLE webhook_deliveries (
        id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id          uuid NOT NULL REFERENCES merchants(id),
        event_id             uuid NOT NULL REFERENCES events(id),
        endpoint_id          uuid NOT NULL REFERENCES webhook_endpoints(id),
        status               text NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'succeeded', 'failed', 'dead')),
        attempt_count        int NOT NULL DEFAULT 0,
        next_attempt_at      timestamptz NULL DEFAULT now(),
        last_attempt_at      timestamptz NULL,
        last_response_status int NULL,
        last_response_body   text NULL CHECK (octet_length(last_response_body) <= 2048),
        last_error           text NULL,
        locked_until         timestamptz NULL,     -- lease taken by a worker while sending
        created_at           timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT webhook_deliveries_once UNIQUE (event_id, endpoint_id)
      )`);
    // The worker's query: due deliveries, oldest first.
    await q.query(
      `CREATE INDEX webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at)`,
    );
    await q.query(
      `CREATE INDEX webhook_deliveries_endpoint ON webhook_deliveries (endpoint_id, created_at DESC)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE webhook_deliveries`);
    await q.query(`DROP TABLE webhook_endpoints`);
  }
}
