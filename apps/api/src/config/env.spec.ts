import { loadConfig } from './env';

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'secret' };

describe('loadConfig', () => {
  it('fills defaults', () => {
    const c = loadConfig({ ...base });
    expect(c).toMatchObject({ nodeEnv: 'development', port: 3000, workerMode: 'separate' });
    expect(c.databaseOwnerUrl).toBe('postgres://x');
  });

  it('trusts no proxy unless told how many hops', () => {
    expect(loadConfig(base).trustProxyHops).toBe(0);
    expect(loadConfig({ ...base, TRUST_PROXY_HOPS: '1' }).trustProxyHops).toBe(1);
    expect(() => loadConfig({ ...base, TRUST_PROXY_HOPS: 'yes' })).toThrow('TRUST_PROXY_HOPS');
  });

  it('refuses to start without a database url', () => {
    expect(() => loadConfig({ JWT_SECRET: 's' })).toThrow('DATABASE_URL');
  });

  it('rejects an invalid port and unknown modes', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrow('PORT');
    expect(() => loadConfig({ ...base, WORKER_MODE: 'both' })).toThrow('WORKER_MODE');
  });

  it('demands a long JWT secret in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow('at least 32');
    expect(
      loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(32) }).nodeEnv,
    ).toBe('production');
  });
});
