import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Loads apps/api/.env for local runs using Node's built-in loader (no dotenv dependency).
 * Variables already set in the environment win, so CI and Docker can override anything.
 */
export function loadEnvFile(path = join(__dirname, '..', '..', '.env')): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
