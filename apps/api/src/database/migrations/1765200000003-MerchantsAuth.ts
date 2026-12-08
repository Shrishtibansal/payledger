import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Merchants, API keys, the audit log and the API request log (Sections 6, 10, 11).
 */
export class MerchantsAuth1765200000003 implements MigrationInterface {
  name = 'MerchantsAuth1765200000003';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE merchants (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name          text NOT NULL,
        email         text NOT NULL CHECK (email = lower(email)),  -- stored lower-case
        password_hash text NOT NULL,
        status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        role          text NOT NULL DEFAULT 'merchant' CHECK (role IN ('merchant', 'admin')),
        created_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT merchants_email_unique UNIQUE (email)
      )`);

    await q.query(`
      CREATE TABLE api_keys (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id  uuid NOT NULL REFERENCES merchants(id),
        name         text NOT NULL,
        prefix       text NOT NULL,            -- first 12 characters, for display
        key_hash     text NOT NULL,            -- SHA-256 of the full key; the key itself is never stored
        last4        text NOT NULL,
        last_used_at timestamptz NULL,
        revoked_at   timestamptz NULL,
        created_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT api_keys_key_hash_unique UNIQUE (key_hash)
      )`);
    await q.query(`CREATE INDEX api_keys_merchant ON api_keys (merchant_id, created_at DESC)`);

    // Append-only like the ledger: the app may INSERT and SELECT, never rewrite history.
    await q.query(`
      CREATE TABLE audit_log (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NULL REFERENCES merchants(id),
        actor       text NOT NULL,               -- e.g. merchant:<id>, api_key:<id>, system
        action      text NOT NULL,               -- e.g. login, api_key.created
        entity_type text NULL,
        entity_id   text NULL,
        ip          text NULL,
        request_id  text NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`CREATE INDEX audit_log_merchant ON audit_log (merchant_id, created_at DESC)`);
    await q.query(`
      CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
      FOR EACH ROW EXECUTE FUNCTION forbid_mutation()`);
    await q.query(`REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM payledger_app`);

    // Operational log, not history: kept 7 days, so the app may delete old rows.
    await q.query(`
      CREATE TABLE api_request_logs (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        merchant_id uuid NOT NULL REFERENCES merchants(id),
        request_id  text NOT NULL,
        method      text NOT NULL,
        path        text NOT NULL,
        status      int  NOT NULL,
        duration_ms int  NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX api_request_logs_merchant ON api_request_logs (merchant_id, created_at DESC)`,
    );
    await q.query(`CREATE INDEX api_request_logs_created ON api_request_logs (created_at)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE api_request_logs`);
    await q.query(`DROP TABLE audit_log`);
    await q.query(`DROP TABLE api_keys`);
    await q.query(`DROP TABLE merchants`);
  }
}
