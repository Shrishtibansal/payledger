import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { requestHash } from '../src/idempotency/canonical-json';
import { IdempotencyService } from '../src/idempotency/idempotency.service';
import { createMerchant, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Idempotency keys (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;

  const post = (path: string, body: object = {}, key?: string) => {
    const req = request(app.getHttpServer()).post(path).set('Authorization', `Bearer ${m.apiKey}`);
    if (key !== undefined) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const count = async (sql: string) => Number((await db.query(sql))[0].count);

  async function readyIntent(number = '4242424242424242'): Promise<string> {
    const pm = await post('/v1/payment_methods', {
      card: { number, exp_month: 12, exp_year: 2034, cvc: '123' },
    }).expect(201);
    const pi = await post('/v1/payment_intents', {
      amount: 10_000,
      currency: 'usd',
      payment_method: pm.body.id,
    }).expect(201);
    return pi.body.id;
  }

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
    await owner.destroy();
  });
  beforeEach(async () => {
    await resetDatabase(owner);
    m = await createMerchant(app);
  });

  it('confirm requires a valid Idempotency-Key', async () => {
    const id = await readyIntent();
    const missing = await post(`/v1/payment_intents/${id}/confirm`).expect(400);
    expect(missing.body.error).toMatchObject({
      code: 'idempotency_key_missing',
      param: 'Idempotency-Key',
    });
    await post(`/v1/payment_intents/${id}/confirm`, {}, 'has space').expect(400);
    await post(`/v1/payment_intents/${id}/confirm`, {}, 'k'.repeat(256)).expect(400);
    expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(0);
  });

  it('a retry with the same key replays the stored response and charges once', async () => {
    const id = await readyIntent();
    const first = await post(`/v1/payment_intents/${id}/confirm`, {}, 'key-1').expect(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    const second = await post(`/v1/payment_intents/${id}/confirm`, {}, 'key-1').expect(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.text).toBe(first.text); // byte-for-byte, not just the same data
    expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(1);
    expect(await count(`SELECT count(*) FROM ledger_transactions`)).toBe(1);
  });

  it('reusing a key for a different request is a 422', async () => {
    const id = await readyIntent();
    const other = await readyIntent();
    await post(`/v1/payment_intents/${id}/confirm`, {}, 'key-2').expect(200);

    const otherPath = await post(`/v1/payment_intents/${other}/confirm`, {}, 'key-2').expect(422);
    expect(otherPath.body.error).toMatchObject({
      type: 'idempotency_error',
      code: 'idempotency_key_reuse',
    });

    await post('/v1/customers', { name: 'A' }, 'key-3').expect(201);
    await post('/v1/customers', { name: 'B' }, 'key-3').expect(422);
    // Same body with keys in a different order is the same request.
    const a = await post('/v1/customers', { name: 'C', email: 'c@example.test' }, 'key-4').expect(
      201,
    );
    const b = await post('/v1/customers', { email: 'c@example.test', name: 'C' }, 'key-4').expect(
      201,
    );
    expect(b.body.id).toBe(a.body.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
  });

  it('a key whose first request is still running gets 409 with Retry-After', async () => {
    const id = await readyIntent();
    const path = `/v1/payment_intents/${id}/confirm`;
    await db.query(
      `INSERT INTO idempotency_keys (merchant_id, key, request_method, request_path, request_hash, status)
       VALUES ($1, 'busy', 'POST', $2, $3, 'in_progress')`,
      [m.id, path, requestHash({})],
    );
    const res = await post(path, {}, 'busy').expect(409);
    expect(res.body.error).toMatchObject({
      type: 'idempotency_error',
      code: 'request_in_progress',
    });
    expect(res.headers['retry-after']).toBe('1');
    expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(0);
  });

  it('an abandoned in-progress key (process died) is taken over after 60 s', async () => {
    const id = await readyIntent();
    const path = `/v1/payment_intents/${id}/confirm`;
    await db.query(
      `INSERT INTO idempotency_keys (merchant_id, key, request_method, request_path, request_hash, status, created_at)
       VALUES ($1, 'stale', 'POST', $2, $3, 'in_progress', now() - interval '2 minutes')`,
      [m.id, path, requestHash({})],
    );
    expect((await post(path, {}, 'stale').expect(200)).body.status).toBe('succeeded');
  });

  it('stores business errors (replayed) but not validation errors', async () => {
    // Validation error: not stored, so the same key works with a corrected body.
    await post('/v1/payment_intents', { amount: 10.5, currency: 'usd' }, 'create-1').expect(400);
    const created = await post(
      '/v1/payment_intents',
      { amount: 1000, currency: 'usd' },
      'create-1',
    ).expect(201);

    // Business error (no payment method yet): stored and replayed even after the cause is fixed.
    const path = `/v1/payment_intents/${created.body.id}/confirm`;
    const first = await post(path, {}, 'confirm-1').expect(409);
    const replay = await post(path, {}, 'confirm-1').expect(409);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);

    // A new key is a new request.
    const pm = await post('/v1/payment_methods', {
      card: { number: '4242424242424242', exp_month: 12, exp_year: 2034, cvc: '123' },
    });
    await post(path, { payment_method: pm.body.id }, 'confirm-2').expect(200);
  });

  it('keys are per merchant', async () => {
    const mine = await post('/v1/customers', { name: 'Mine' }, 'shared-key').expect(201);
    const me = m;
    m = await createMerchant(app);
    const theirs = await post('/v1/customers', { name: 'Mine' }, 'shared-key').expect(201);
    expect(theirs.body.id).not.toBe(mine.body.id);
    expect(theirs.headers['idempotent-replayed']).toBeUndefined();
    m = me;
  });

  it('an expired key can be used again, and the cleanup job deletes expired keys', async () => {
    await post('/v1/customers', { name: 'Old' }, 'old-key').expect(201);
    await db.query(`UPDATE idempotency_keys SET expires_at = now() - interval '1 second'`);
    const again = await post('/v1/customers', { name: 'New' }, 'old-key').expect(201);
    expect(again.headers['idempotent-replayed']).toBeUndefined();

    await post('/v1/customers', { name: 'X' }, 'gone').expect(201);
    await db.query(
      `UPDATE idempotency_keys SET expires_at = now() - interval '1 second' WHERE key = 'gone'`,
    );
    expect(await app.get(IdempotencyService).deleteExpired()).toBe(1);
    expect(await count(`SELECT count(*) FROM idempotency_keys`)).toBe(1);
  });

  it('100 parallel confirms with the same key: exactly one charge', async () => {
    const id = await readyIntent();
    const results = await Promise.all(
      Array.from({ length: 100 }, () => post(`/v1/payment_intents/${id}/confirm`, {}, 'same-key')),
    );
    const ok = results.filter((r) => r.status === 200);
    const busy = results.filter((r) => r.status === 409);
    expect(ok.length + busy.length).toBe(100);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of ok) expect(r.body).toMatchObject({ id, status: 'succeeded' });
    for (const r of busy) expect(r.body.error.code).toBe('request_in_progress');

    expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(1);
    expect(await count(`SELECT count(*) FROM ledger_transactions WHERE type = 'capture'`)).toBe(1);
    const [{ balance }] = await db.query(
      `SELECT balance FROM ledger_accounts WHERE code = 'merchant_payable'`,
    );
    expect(Number(balance)).toBe(9_680);
  });
});
