import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Baseline privileges for the restricted application role.
 *
 * Every table the owner creates from now on is automatically readable and writable by
 * payledger_app. Ledger and audit tables then REVOKE UPDATE/DELETE from it in their own
 * migrations (Phase 1), so append-only is enforced by the database, not just by our code.
 * The app role never gets CREATE, so it cannot change the schema.
 */
export class Baseline1765200000001 implements MigrationInterface {
  name = 'Baseline1765200000001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`GRANT USAGE ON SCHEMA public TO payledger_app`);
    await q.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO payledger_app`,
    );
    await q.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO payledger_app`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM payledger_app`,
    );
    await q.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM payledger_app`,
    );
    await q.query(`REVOKE USAGE ON SCHEMA public FROM payledger_app`);
  }
}
