import 'reflect-metadata';
import { loadEnvFile } from '../../src/config/load-env-file';
import { createDataSource } from '../../src/database/data-source';

/** Runs once before the integration suite: bring the test database schema up to date. */
export default async function globalSetup(): Promise<void> {
  loadEnvFile();
  const url = process.env.DATABASE_OWNER_URL_TEST;
  if (!url) throw new Error('Integration tests need DATABASE_OWNER_URL_TEST (see .env.example)');
  const ds = await createDataSource(url).initialize();
  try {
    await ds.runMigrations({ transaction: 'each' });
  } finally {
    await ds.destroy();
  }
}
