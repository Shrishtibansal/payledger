import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customers, the fake processor's own tables, payment methods, payment intents and events
 * (Sections 5.3, 6, 9).
 */
export class Payments1765200000004 implements MigrationInterface {
  name = 'Payments1765200000004';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE customers (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id),
        email       text NULL,
        name        text NULL,
        metadata    jsonb NOT NULL DEFAULT '{}',
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX customers_merchant ON customers (merchant_id, created_at DESC)`);

    // --- The fake processor. Behaves like an external system: the rest of the app never reads
    // these tables, it only calls FakeProcessorService. Card numbers are not stored here either:
    // only what the test card should do.
    await q.query(`
      CREATE TABLE processor_cards (
        token      text PRIMARY KEY,
        brand      text NOT NULL,
        last4      text NOT NULL,
        behavior   text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE TABLE processor_charges (
        id           text PRIMARY KEY,                 -- ch_...
        reference    text NOT NULL,                    -- our confirm-attempt reference
        token        text NOT NULL REFERENCES processor_cards(token),
        amount       bigint NOT NULL CHECK (amount > 0),
        currency     text NOT NULL,
        status       text NOT NULL CHECK (status IN ('approved', 'declined')),
        decline_code text NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        -- Idempotent on the reference: the same intent can never be charged twice.
        CONSTRAINT processor_charges_reference_unique UNIQUE (reference)
      )`);

    await q.query(`
      CREATE TABLE payment_methods (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id),
        customer_id uuid NULL REFERENCES customers(id),
        token       text NOT NULL,
        brand       text NOT NULL,
        last4       text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
        exp_month   int  NOT NULL CHECK (exp_month BETWEEN 1 AND 12),
        exp_year    int  NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT payment_methods_token_unique UNIQUE (token)
      )`);
    await q.query(
      `CREATE INDEX payment_methods_merchant ON payment_methods (merchant_id, created_at DESC)`,
    );

    await q.query(`
      CREATE TABLE payment_intents (
        id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id         uuid NOT NULL REFERENCES merchants(id),
        customer_id         uuid NULL REFERENCES customers(id),
        payment_method_id   uuid NULL REFERENCES payment_methods(id),
        amount              bigint NOT NULL CHECK (amount > 0),
        currency            text NOT NULL,
        status              text NOT NULL CHECK (status IN ('requires_payment_method', 'requires_confirmation',
                                                            'processing', 'succeeded', 'canceled')),
        description         text NULL,
        metadata            jsonb NOT NULL DEFAULT '{}',
        fee_amount          bigint NULL,
        net_amount          bigint NULL,
        failure_code        text NULL,
        failure_message     text NULL,
        processor_reference text NULL,
        version             int NOT NULL DEFAULT 1,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        -- A succeeded intent always has its fee split recorded.
        CONSTRAINT payment_intents_succeeded_has_fee CHECK (
          status <> 'succeeded' OR (fee_amount IS NOT NULL AND net_amount IS NOT NULL AND fee_amount + net_amount = amount))
      )`);
    await q.query(
      `CREATE INDEX payment_intents_merchant ON payment_intents (merchant_id, created_at DESC)`,
    );
    // The recovery job looks for intents stuck in processing.
    await q.query(
      `CREATE INDEX payment_intents_processing ON payment_intents (updated_at) WHERE status = 'processing'`,
    );

    // Events are facts that happened: immutable, like the ledger.
    await q.query(`
      CREATE TABLE events (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id),
        type        text NOT NULL,
        payload     jsonb NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX events_merchant ON events (merchant_id, created_at DESC)`);
    await q.query(`
      CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events
      FOR EACH ROW EXECUTE FUNCTION forbid_mutation()`);
    await q.query(`REVOKE UPDATE, DELETE, TRUNCATE ON events FROM payledger_app`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE events`);
    await q.query(`DROP TABLE payment_intents`);
    await q.query(`DROP TABLE payment_methods`);
    await q.query(`DROP TABLE processor_charges`);
    await q.query(`DROP TABLE processor_cards`);
    await q.query(`DROP TABLE customers`);
  }
}
