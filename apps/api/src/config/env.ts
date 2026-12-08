/**
 * Typed, validated configuration.
 *
 * The app refuses to start with missing or malformed settings instead of failing later in the
 * middle of a request. Everything is read once, here, so the rest of the code never touches
 * process.env directly.
 */
export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  databaseOwnerUrl: string;
  jwtSecret: string;
  dashboardOrigin: string;
  workerMode: 'separate' | 'embedded';
  logLevel: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  }
  return value;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${name} must be one of ${allowed.join(', ')}; got "${value}"`);
  }
  return value as T;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = oneOf(
    env.NODE_ENV ?? 'development',
    ['development', 'test', 'production'] as const,
    'NODE_ENV',
  );
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT must be a valid port number; got "${env.PORT}"`);
  }
  const jwtSecret = required(env, 'JWT_SECRET');
  if (nodeEnv === 'production' && jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters in production');
  }
  return {
    nodeEnv,
    port,
    databaseUrl: required(env, 'DATABASE_URL'),
    databaseOwnerUrl: env.DATABASE_OWNER_URL ?? required(env, 'DATABASE_URL'),
    jwtSecret,
    dashboardOrigin: env.DASHBOARD_ORIGIN ?? 'http://localhost:5173',
    workerMode: oneOf(
      env.WORKER_MODE ?? 'separate',
      ['separate', 'embedded'] as const,
      'WORKER_MODE',
    ),
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}

/** Nest injection token for AppConfig. */
export const APP_CONFIG = Symbol('APP_CONFIG');
