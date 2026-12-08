import 'reflect-metadata';
import { loadEnvFile } from '../config/load-env-file';
import { createDataSource } from './data-source';

/**
 * Runs pending migrations as the OWNER role (DATABASE_OWNER_URL). The application role is not
 * allowed to change the schema or rewrite ledger rows; only migrations may.
 *
 *   npm run migration:run            # development database
 *   npm run migration:run -- --test  # test database
 */
async function main(): Promise<void> {
  loadEnvFile();
  const test = process.argv.includes('--test');
  const url = test ? process.env.DATABASE_OWNER_URL_TEST : process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error(`Set ${test ? 'DATABASE_OWNER_URL_TEST' : 'DATABASE_OWNER_URL'}`);
  const ds = await createDataSource(url).initialize();
  try {
    const ran = await ds.runMigrations({ transaction: 'each' });
    console.log(
      ran.length
        ? `Ran ${ran.length} migration(s): ${ran.map((m) => m.name).join(', ')}`
        : 'No pending migrations.',
    );
  } finally {
    await ds.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
