import { loadEnvFile } from '../../src/config/load-env-file';

/**
 * Points the app at the TEST database. Call before building any Nest module in a test.
 * The app still connects as the restricted payledger_app role, exactly like production.
 */
export function useTestEnv(): void {
  loadEnvFile();
  const appUrl = process.env.DATABASE_URL_TEST;
  const ownerUrl = process.env.DATABASE_OWNER_URL_TEST;
  if (!appUrl || !ownerUrl) {
    throw new Error('Set DATABASE_URL_TEST and DATABASE_OWNER_URL_TEST (see .env.example)');
  }
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = appUrl;
  process.env.DATABASE_OWNER_URL = ownerUrl;
  // Tests are fast and unthrottled unless a suite overrides these on purpose.
  process.env.PROCESSOR_LATENCY_MS = '0';
  process.env.RATE_LIMIT_PER_MINUTE = '1000000';
  process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-1234';
}
