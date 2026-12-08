import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Store idempotent responses as `json`, not `jsonb`, so a replay is byte-for-byte the original.
 *
 * jsonb re-orders object keys (by length, then bytes), so a replayed body had the same data in a
 * different order. Clients that parse JSON never noticed, but a client that hashes or diffs the
 * raw response would. `json` keeps the text exactly as written. Found by the load test (D-038).
 */
export class IdempotencyExactReplay1765200000009 implements MigrationInterface {
  name = 'IdempotencyExactReplay1765200000009';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE idempotency_keys ALTER COLUMN response_body TYPE json USING response_body::json`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE idempotency_keys ALTER COLUMN response_body TYPE jsonb USING response_body::jsonb`,
    );
  }
}
