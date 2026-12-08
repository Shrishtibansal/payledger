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
  /** Requests per API key per 60-second window (Section 10). */
  rateLimitPerMinute: number;
  /** Artificial delay of the fake processor, to make "processing" observable. */
  processorLatencyMs: number;
  /** Simulated bank transfer time before a payout is marked paid. */
  payoutDelaySeconds: number;
  /** Allow webhook URLs on localhost/private networks. Only sensible in development and tests. */
  allowPrivateWebhookUrls: boolean;
  webhookTimeoutMs: number;
  /** Reverse proxies in front of the API (nginx, a platform router), so req.ip is the client. */
  trustProxyHops: number;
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

function positiveInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${name} must be a positive integer; got "${value}"`);
  return n;
}

function nonNegativeInt(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0)
    throw new Error(`${name} must be a whole number >= 0; got "${value}"`);
  return n;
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
    rateLimitPerMinute: positiveInt(env.RATE_LIMIT_PER_MINUTE ?? '100', 'RATE_LIMIT_PER_MINUTE'),
    processorLatencyMs: nonNegativeInt(env.PROCESSOR_LATENCY_MS ?? '0', 'PROCESSOR_LATENCY_MS'),
    payoutDelaySeconds: nonNegativeInt(env.PAYOUT_DELAY_SECONDS ?? '30', 'PAYOUT_DELAY_SECONDS'),
    // Section 8: localhost only when NODE_ENV=development, never in production.
    allowPrivateWebhookUrls:
      nodeEnv === 'development' && env.WEBHOOK_ALLOW_PRIVATE_URLS !== 'false',
    webhookTimeoutMs: positiveInt(env.WEBHOOK_TIMEOUT_MS ?? '5000', 'WEBHOOK_TIMEOUT_MS'),
    trustProxyHops: nonNegativeInt(env.TRUST_PROXY_HOPS ?? '0', 'TRUST_PROXY_HOPS'),
  };
}

/** Nest injection token for AppConfig. */
export const APP_CONFIG = Symbol('APP_CONFIG');
