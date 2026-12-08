import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createMerchant, eventually, paidIntent, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Dashboard endpoints (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;
  const asDashboard = (method: 'get' | 'post', path: string, merchant = m) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${merchant.token}`);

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

  it('the dashboard session can read /v1 resources, without appearing in the API request log', async () => {
    await paidIntent(app, m);
    const list = await asDashboard('get', '/v1/payment_intents').expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.headers['x-ratelimit-limit']).toBeUndefined();

    await request(app.getHttpServer())
      .get('/v1/account')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .expect(200);
    const logs = await eventually(async () => {
      const rows: { path: string }[] = await db.query(`SELECT path FROM api_request_logs`);
      return rows.some((r) => r.path === '/v1/account') ? rows : null;
    });
    // Only the API-key create from paidIntent() is logged, not the dashboard's list call.
    expect(logs.filter((r) => r.path === '/v1/payment_intents')).toHaveLength(1);

    await request(app.getHttpServer())
      .get('/v1/payment_intents')
      .set('Authorization', 'Bearer not-a-token')
      .expect(401);
  });

  it('"Create test payment" charges a test card in one call', async () => {
    const ok = await asDashboard('post', '/dashboard/test-payment')
      .send({ amount: 2500, currency: 'usd', card: '4242424242424242' })
      .expect(201);
    expect(ok.body).toMatchObject({ status: 'succeeded', amount: 2500, fee_amount: 103 });
    const declined = await asDashboard('post', '/dashboard/test-payment')
      .send({ amount: 2500, currency: 'usd', card: '4000000000000002' })
      .expect(201);
    expect(declined.body).toMatchObject({
      status: 'requires_payment_method',
      last_payment_error: { code: 'card_declined' },
    });
    await asDashboard('post', '/dashboard/test-payment')
      .send({ amount: 2500, currency: 'usd', card: '6011111111111117' })
      .expect(400);
    await asDashboard('post', '/dashboard/test-payment')
      .send({ amount: 10, currency: 'usd', card: '4242424242424242' })
      .expect(400);
  });

  it('payment detail shows refunds, the event timeline and the ledger entries', async () => {
    const pi = await paidIntent(app, m);
    await request(app.getHttpServer())
      .post('/v1/refunds')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .set('Idempotency-Key', randomUUID())
      .send({ payment_intent: pi.id, amount: 1_000 })
      .expect(201);

    const res = await asDashboard('get', `/dashboard/payments/${pi.id}`).expect(200);
    expect(res.body.payment.status).toBe('succeeded');
    expect(res.body.card).toEqual({ brand: 'visa', last4: '4242' });
    expect(res.body.amount_refunded).toBe(1_000);
    expect(res.body.events.map((e: { type: string }) => e.type)).toEqual([
      'payment_intent.succeeded',
      'refund.created',
    ]);
    expect(
      res.body.ledger.map(
        (l: { type: string; account: string; direction: string; amount: number }) => [
          l.type,
          l.account,
          l.direction,
          l.amount,
        ],
      ),
    ).toEqual([
      ['capture', 'platform_cash', 'debit', 10_000],
      ['capture', 'merchant_payable', 'credit', 9_680],
      ['capture', 'platform_fee_revenue', 'credit', 320],
      ['refund', 'merchant_payable', 'debit', 1_000],
      ['refund', 'platform_cash', 'credit', 1_000],
    ]);

    const other = await createMerchant(app);
    await asDashboard('get', `/dashboard/payments/${pi.id}`, other).expect(404);
  });

  it('overview: volume by day, success rate, totals and available balance', async () => {
    await paidIntent(app, m, 10_000);
    await paidIntent(app, m, 5_000);
    await asDashboard('post', '/dashboard/test-payment')
      .send({ amount: 3000, currency: 'usd', card: '4000000000000002' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/v1/customers')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .send({ name: 'C' })
      .expect(201);

    const res = await asDashboard('get', '/dashboard/overview').expect(200);
    const today = new Date().toISOString().slice(0, 10);
    expect(res.body.volume).toEqual([{ day: today, currency: 'usd', amount: 15_000, count: 2 }]);
    expect(res.body.success_rate).toBeCloseTo(2 / 3);
    expect(res.body.totals).toEqual([{ currency: 'usd', gross: 15_000, refunded: 0, payments: 2 }]);
    expect(res.body.customers).toBe(1);
    expect(res.body.available).toEqual([{ currency: 'usd', amount: 9_680 + 4_825 }]);
    await request(app.getHttpServer())
      .get('/dashboard/overview')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .expect(401);
  });
});
