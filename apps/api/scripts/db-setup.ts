import { Client } from 'pg';

/**
 * One-time local setup (run as a Postgres superuser, e.g. your own Homebrew user):
 *
 *   npm run db:setup -w apps/api
 *
 * Creates two roles and two databases:
 *   payledger_owner  owns the schema and runs migrations
 *   payledger_app    what the API connects as: no DDL, and (from Phase 1) no UPDATE/DELETE on
 *                    ledger tables, so even a bug in the app cannot rewrite money history.
 *   payledger_dev, payledger_test
 *
 * Passwords here are for a local, test-mode database only. Production uses real secrets.
 * Safe to run again: everything is "create if missing".
 */
const ADMIN_URL = process.env.PG_ADMIN_URL ?? 'postgres://localhost:5432/postgres';
const ROLES = [
  { name: 'payledger_owner', password: 'payledger_owner_dev' },
  { name: 'payledger_app', password: 'payledger_app_dev' },
];
const DATABASES = ['payledger_dev', 'payledger_test'];

async function main(): Promise<void> {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    for (const role of ROLES) {
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role.name]);
      if (exists.rowCount === 0) {
        await admin.query(`CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
        console.log(`created role ${role.name}`);
      }
    }
    for (const db of DATABASES) {
      const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [db]);
      if (exists.rowCount === 0) {
        await admin.query(`CREATE DATABASE ${db} OWNER payledger_owner`);
        console.log(`created database ${db}`);
      }
      await admin.query(`GRANT CONNECT ON DATABASE ${db} TO payledger_app`);
      // gen_random_uuid() is built in since Postgres 13, so no extension is needed.
    }
  } finally {
    await admin.end();
  }
  console.log('Database setup done. Next: npm run migration:run -w apps/api');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
