import { DataSource } from 'typeorm';
import { createDataSource } from '../../src/database/data-source';
import { useTestEnv } from './test-env';

/**
 * Two connections to the test database:
 *  - app:   the restricted payledger_app role, exactly what the API uses;
 *  - owner: the migration role, only for wiping data between tests and for proving that even
 *           the owner cannot rewrite ledger history.
 */
export async function openTestDataSources(): Promise<{ app: DataSource; owner: DataSource }> {
  useTestEnv();
  const app = await createDataSource(process.env.DATABASE_URL_TEST!).initialize();
  const owner = await createDataSource(process.env.DATABASE_OWNER_URL_TEST!).initialize();
  return { app, owner };
}

/** Empties every table except the migrations log. TRUNCATE does not fire row triggers. */
export async function resetDatabase(owner: DataSource): Promise<void> {
  const rows: { tablename: string }[] = await owner.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations'`,
  );
  if (rows.length === 0) return;
  const tables = rows.map((r) => `"${r.tablename}"`).join(', ');
  await owner.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}
