import 'reflect-metadata';
import { loadEnvFile } from '../src/config/load-env-file';
import { createDataSource } from '../src/database/data-source';

/**
 * Gives an existing merchant the admin role (trial balance, reconciliation).
 * Usage: npm run make-admin -w apps/api -- owner@example.test
 * Registration never creates admins; this needs database access, which is the point.
 */
async function main(): Promise<void> {
  loadEnvFile();
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Usage: make-admin <email>');
  const ds = await createDataSource(process.env.DATABASE_URL!).initialize();
  try {
    const [, count]: [unknown, number] = await ds.query(
      `UPDATE merchants SET role = 'admin' WHERE email = $1`,
      [email],
    );
    console.log(count === 1 ? `${email} is now an admin.` : `No merchant with email ${email}.`);
  } finally {
    await ds.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
