import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { LedgerService } from '../src/ledger/ledger.service';
import { PayoutsService } from '../src/payouts/payouts.service';
import { createMerchant, paidIntent, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Refunds, payouts and balance (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;

  const auth = (merchant = m) => ({ Authorization: `Bearer ${merchant.apiKey}` });
  const get = (path: string) => request(app.getHttpServer()).get(path).set(auth());
  const refund = (body: object, key: string | null = randomUUID(), merchant = m) => {
    const req = request(app.getHttpServer()).post('/v1/refunds').set(auth(merchant));
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const payout = (body: object, key: string | null = randomUUID()) => {
    const req = request(app.getHttpServer()).post('/v1/payouts').set(auth());
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const available = async (currency = 'usd') =>
    (
      (await get('/v1/balance').expect(200)).body.available as {
        amount: number;
        currency: string;
      }[]
    ).find((b) => b.currency === currency)?.amount;
  const books = async () => {
    const ledger = app.get(LedgerService);
    const trial = await ledger.trialBalance(db.manager);
    const wrong = await ledger.accountsWithWrongBalance(db.manager);
    return { balanced: trial.every((t) => t.debitsEqualCredits && t.equationHolds), wrong };
  };

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp({ payoutDelaySeconds: 0 });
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

  describe('refunds', () => {
    it('refunds the remaining amount by default; the fee is not returned', async () => {
      const pi = await paidIntent(app, m);
      const res = await refund({ payment_intent: pi.id, reason: 'requested_by_customer' }).expect(
        201,
      );
      expect(res.body).toMatchObject({
        object: 'refund',
        amount: 10_000,
        status: 'succeeded',
        reason: 'requested_by_customer',
      });
      // 9,680 net was credited; 10,000 is taken back: the merchant bears the 320 fee.
      expect(await available()).toBe(-320);
      expect((await books()).balanced).toBe(true);
    });

    it('partial refunds add up to the captured amount and never beyond', async () => {
      const pi = await paidIntent(app, m);
      await refund({ payment_intent: pi.id, amount: 4_000 }).expect(201);
      const tooMuch = await refund({ payment_intent: pi.id, amount: 6_001 }).expect(400);
      expect(tooMuch.body.error).toMatchObject({ code: 'amount_too_large', param: 'amount' });
      const rest = await refund({ payment_intent: pi.id }).expect(201);
      expect(rest.body.amount).toBe(6_000);
      const done = await refund({ payment_intent: pi.id, amount: 1 }).expect(409);
      expect(done.body.error.code).toBe('charge_already_refunded');

      const list = await get(`/v1/refunds?payment_intent=${pi.id}`).expect(200);
      expect(list.body.data.map((r: { amount: number }) => r.amount)).toEqual([6_000, 4_000]);
    });

    it('needs a key, a succeeded payment of this merchant, and writes event + audit', async () => {
      const pi = await paidIntent(app, m);
      expect((await refund({ payment_intent: pi.id }, null).expect(400)).body.error.code).toBe(
        'idempotency_key_missing',
      );

      const unpaid = await request(app.getHttpServer())
        .post('/v1/payment_intents')
        .set(auth())
        .send({ amount: 1000, currency: 'usd' })
        .expect(201);
      expect((await refund({ payment_intent: unpaid.body.id }).expect(409)).body.error.code).toBe(
        'payment_intent_not_refundable',
      );

      const other = await createMerchant(app);
      const res = await refund({ payment_intent: pi.id }, randomUUID(), other).expect(400);
      expect(res.body.error).toMatchObject({ code: 'resource_missing', param: 'payment_intent' });

      const created = await refund({ payment_intent: pi.id, amount: 100 }).expect(201);
      expect(
        (await get('/v1/events?type=refund.created').expect(200)).body.data[0].data.object.id,
      ).toBe(created.body.id);
      const [audit] = await db.query(`SELECT actor FROM audit_log WHERE action = 'refund.created'`);
      expect(audit.actor).toBe(`api_key:${m.apiKeyId}`);
    });

    it('50 parallel partial refunds never exceed the captured amount', async () => {
      const pi = await paidIntent(app, m);
      const results = await Promise.all(
        Array.from({ length: 50 }, () => refund({ payment_intent: pi.id, amount: 300 })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(33); // 33 × 300 = 9,900
      expect(results.filter((r) => r.status === 400)).toHaveLength(17); // 100 left < 300
      const [{ total }] = await db.query(`SELECT sum(amount)::int AS total FROM refunds`);
      expect(total).toBe(9_900);
      expect((await books()).wrong).toEqual([]);
    });
  });

  describe('payouts', () => {
    it('pays out from the available balance and refuses more with 422 insufficient_balance', async () => {
      await paidIntent(app, m);
      const res = await payout({ amount: 5_000, currency: 'usd' }).expect(201);
      expect(res.body).toMatchObject({ object: 'payout', amount: 5_000, status: 'pending' });
      expect(await available()).toBe(4_680);

      const refused = await payout({ amount: 4_681, currency: 'usd' }).expect(422);
      expect(refused.body.error).toMatchObject({ code: 'insufficient_balance', param: 'amount' });
      await payout({ amount: 100, currency: 'inr' }).expect(422); // no inr balance at all
      expect((await get('/v1/payouts').expect(200)).body.data).toHaveLength(1);
    });

    it('the settlement job marks due payouts paid and emits payout.paid', async () => {
      await paidIntent(app, m);
      const due = await payout({ amount: 1_000, currency: 'usd' }).expect(201);
      const later = await payout({ amount: 1_000, currency: 'usd' }).expect(201);
      await db.query(`UPDATE payouts SET arrival_date = now() + interval '1 hour' WHERE id = $1`, [
        later.body.id,
      ]);

      expect(await app.get(PayoutsService).settleDue()).toBe(1);
      expect((await get(`/v1/payouts/${due.body.id}`).expect(200)).body).toMatchObject({
        status: 'paid',
        paid_at: expect.any(Number),
      });
      expect((await get(`/v1/payouts/${later.body.id}`).expect(200)).body.status).toBe('pending');
      const paid = await get('/v1/events?type=payout.paid').expect(200);
      expect(
        paid.body.data.map((e: { data: { object: { id: string } } }) => e.data.object.id),
      ).toEqual([due.body.id]);
      expect(await app.get(PayoutsService).settleDue()).toBe(0);
    });

    it('needs an Idempotency-Key, validates the amount', async () => {
      await payout({ amount: 100, currency: 'usd' }, null).expect(400);
      expect((await payout({ amount: 0, currency: 'usd' }).expect(400)).body.error.param).toBe(
        'amount',
      );
      expect((await payout({ amount: 100, currency: 'eur' }).expect(400)).body.error.param).toBe(
        'currency',
      );
    });

    it('50 parallel payouts never take the balance below zero', async () => {
      await paidIntent(app, m); // 9,680 available
      const results = await Promise.all(
        Array.from({ length: 50 }, () => payout({ amount: 500, currency: 'usd' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(19); // 19 × 500 = 9,500
      expect(results.filter((r) => r.status === 422)).toHaveLength(31);
      expect(await available()).toBe(180);
      expect((await books()).wrong).toEqual([]);
    });

    it('the balance goes negative only through refunds', async () => {
      const pi = await paidIntent(app, m);
      await payout({ amount: 9_680, currency: 'usd' }).expect(201);
      expect(await available()).toBe(0);
      await refund({ payment_intent: pi.id }).expect(201);
      expect(await available()).toBe(-10_000);
      await payout({ amount: 1, currency: 'usd' }).expect(422);
    });
  });

  describe('balance and balance transactions', () => {
    it('lists every change with amount, fee, net and a correct running balance', async () => {
      const pi = await paidIntent(app, m, 10_000);
      await paidIntent(app, m, 2_000); // fee 88 → net 1,912
      await refund({ payment_intent: pi.id, amount: 1_000 }).expect(201);
      const po = await payout({ amount: 5_000, currency: 'usd' }).expect(201);

      const res = await get('/v1/balance_transactions').expect(200);
      expect(
        res.body.data.map((t: Record<string, unknown>) => [
          t.type,
          t.amount,
          t.fee,
          t.net,
          t.balance,
        ]),
      ).toEqual([
        ['payout', -5_000, 0, -5_000, 5_592],
        ['refund', -1_000, 0, -1_000, 10_592],
        ['charge', 2_000, 88, 1_912, 11_592],
        ['charge', 10_000, 320, 9_680, 9_680],
      ]);
      expect(res.body.data[0].source).toBe(po.body.id);
      expect(await available()).toBe(5_592);

      const page1 = await get('/v1/balance_transactions?limit=3').expect(200);
      const page2 = await get(
        `/v1/balance_transactions?limit=3&starting_after=${page1.body.data[2].id}`,
      ).expect(200);
      expect(page1.body.has_more).toBe(true);
      expect(page2.body).toMatchObject({ has_more: false });
      expect(page2.body.data[0].balance).toBe(9_680); // running totals stay right on later pages
    });

    it('keeps currencies apart', async () => {
      await paidIntent(app, m, 10_000, 'usd');
      await paidIntent(app, m, 50_000, 'inr'); // fee 1,450 + 200 = 1,650
      const balance = await get('/v1/balance').expect(200);
      expect(balance.body.available).toEqual([
        { amount: 48_350, currency: 'inr' },
        { amount: 9_680, currency: 'usd' },
      ]);
      expect(
        (await get('/v1/balance_transactions?currency=inr').expect(200)).body.data,
      ).toHaveLength(1);
    });
  });

  it('mixed parallel load (captures, refunds, payouts) completes without deadlocks and keeps the books exact', async () => {
    const paid = await Promise.all(Array.from({ length: 5 }, () => paidIntent(app, m)));
    const work = [
      ...Array.from({ length: 10 }, () => paidIntent(app, m).then(() => 201)),
      ...paid.flatMap((pi) =>
        [1, 2, 3].map(() => refund({ payment_intent: pi.id, amount: 1_000 }).then((r) => r.status)),
      ),
      ...Array.from({ length: 15 }, () =>
        payout({ amount: 1_000, currency: 'usd' }).then((r) => r.status),
      ),
    ];
    const statuses = await Promise.all(work);
    expect(statuses.every((s) => s === 201 || s === 422)).toBe(true); // no 500s, no deadlock errors

    const { balanced, wrong } = await books();
    expect(balanced).toBe(true);
    expect(wrong).toEqual([]);
  });
});
