import { MigrationInterface, QueryRunner } from 'typeorm';

/** Reconciliation run history (Section 9). */
export class Reconciliation1765200000008 implements MigrationInterface {
  name = 'Reconciliation1765200000008';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE reconciliation_runs (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        status       text NOT NULL CHECK (status IN ('passed', 'failed')),
        checks       jsonb NOT NULL,
        triggered_by text NOT NULL,             -- 'schedule' or 'merchant:<id>'
        started_at   timestamptz NOT NULL,
        finished_at  timestamptz NOT NULL,
        created_at   timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(
      `CREATE INDEX reconciliation_runs_created ON reconciliation_runs (created_at DESC)`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE reconciliation_runs`);
  }
}
