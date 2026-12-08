import { MigrationInterface, QueryRunner } from 'typeorm';

/** Idempotency keys (Section 5.4). */
export class Idempotency1765200000005 implements MigrationInterface {
  name = 'Idempotency1765200000005';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE idempotency_keys (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id     uuid NOT NULL REFERENCES merchants(id),
        key             text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
        request_method  text NOT NULL,
        request_path    text NOT NULL,
        request_hash    text NOT NULL,            -- SHA-256 of the canonical JSON body
        status          text NOT NULL CHECK (status IN ('in_progress', 'completed')),
        response_status int NULL,
        response_body   jsonb NULL,
        created_at      timestamptz NOT NULL DEFAULT now(),
        expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
        CONSTRAINT idempotency_keys_merchant_key UNIQUE (merchant_id, key),
        CONSTRAINT idempotency_keys_completed_has_response CHECK (
          status = 'in_progress' OR (response_status IS NOT NULL AND response_body IS NOT NULL))
      )`);
    await q.query(`CREATE INDEX idempotency_keys_expires ON idempotency_keys (expires_at)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE idempotency_keys`);
  }
}
