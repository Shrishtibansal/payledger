import 'reflect-metadata';
import { loadEnvFile } from './config/load-env-file';

/**
 * The background worker process (Section 4). Jobs are added from Phase 4 onwards
 * (idempotency cleanup, webhook delivery, payout settlement, recovery, reconciliation).
 */
async function main(): Promise<void> {
  loadEnvFile();
  console.log('PayLedger worker: no jobs registered yet.');
}

void main();
