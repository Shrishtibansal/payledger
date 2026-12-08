import { MigrationInterface, QueryRunner } from 'typeorm';

/** Refunds and payouts (Sections 5.5, 6). */
export class RefundsPayouts1765200000006 implements MigrationInterface {
  name = 'RefundsPayouts1765200000006';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE refunds (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id       uuid NOT NULL REFERENCES merchants(id),
        payment_intent_id uuid NOT NULL REFERENCES payment_intents(id),
        amount            bigint NOT NULL CHECK (amount > 0),
        currency          text NOT NULL,
        reason            text NULL CHECK (reason IN ('duplicate', 'fraudulent', 'requested_by_customer')),
        status            text NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded')),
        created_at        timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX refunds_merchant ON refunds (merchant_id, created_at DESC)`);
    await q.query(`CREATE INDEX refunds_payment_intent ON refunds (payment_intent_id)`);

    await q.query(`
      CREATE TABLE payouts (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id  uuid NOT NULL REFERENCES merchants(id),
        amount       bigint NOT NULL CHECK (amount > 0),
        currency     text NOT NULL,
        status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
        arrival_date timestamptz NOT NULL,
        paid_at      timestamptz NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payouts_paid_has_time CHECK ((status = 'paid') = (paid_at IS NOT NULL))
      )`);
    await q.query(`CREATE INDEX payouts_merchant ON payouts (merchant_id, created_at DESC)`);
    await q.query(
      `CREATE INDEX payouts_pending ON payouts (arrival_date) WHERE status = 'pending'`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE payouts`);
    await q.query(`DROP TABLE refunds`);
  }
}
