import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createMerchant, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Customers, payment methods and payment intents (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;

  const api = (merchant: TestMerchant = m) => {
    const auth = { Authorization: `Bearer ${merchant.apiKey}` };
    const server = app.getHttpServer();
    return {
      get: (path: string) => request(server).get(path).set(auth),
      // Confirm requires an Idempotency-Key; each call here is a new request, so a new key.
      post: (path: string, body: object = {}) => {
        const req = request(server).post(path).set(auth);
        if (path.endsWith('/confirm')) req.set('Idempotency-Key', randomUUID());
        return req.send(body);
      },
    };
  };

  async function card(number: string, merchant: TestMerchant = m): Promise<string> {
    const res = await api(merchant)
      .post('/v1/payment_methods', { card: { number, exp_month: 12, exp_year: 2034, cvc: '123' } })
      .expect(201);
    return res.body.id;
  }

  async function intent(body: object = {}, merchant: TestMerchant = m) {
    const res = await api(merchant)
      .post('/v1/payment_intents', { amount: 10_000, currency: 'usd', ...body })
      .expect(201);
    return res.body;
  }

  const ledgerBalances = async (merchantId: string) => {
    const rows: { code: string; balance: string }[] = await db.query(
      `SELECT code, balance FROM ledger_accounts WHERE merchant_id = $1 OR merchant_id IS NULL`,
      [merchantId],
    );
    return Object.fromEntries(rows.map((r) => [r.code, Number(r.balance)]));
  };
  const count = async (sql: string, params: unknown[] = []) =>
    Number((await db.query(sql, params))[0].count);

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

  describe('customers', () => {
    it('creates, fetches and lists customers and emits customer.created', async () => {
      const created = await api()
        .post('/v1/customers', {
          email: 'Jenny@Example.test',
          name: 'Jenny',
          metadata: { tier: 'gold' },
        })
        .expect(201);
      expect(created.body).toMatchObject({
        object: 'customer',
        email: 'jenny@example.test',
        metadata: { tier: 'gold' },
      });
      await api().post('/v1/customers', { name: 'Other' }).expect(201);

      await api().get(`/v1/customers/${created.body.id}`).expect(200);
      const filtered = await api().get('/v1/customers?email=jenny@example.test').expect(200);
      expect(filtered.body.data.map((c: { id: string }) => c.id)).toEqual([created.body.id]);

      const events = await api().get('/v1/events?type=customer.created').expect(200);
      expect(events.body.data).toHaveLength(2);
      expect(events.body.data[1].data.object.id).toBe(created.body.id);
    });

    it('validates metadata and refuses unknown fields', async () => {
      const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v']));
      expect(
        (await api().post('/v1/customers', { metadata: tooMany }).expect(400)).body.error.param,
      ).toBe('metadata');
      expect(
        (
          await api()
            .post('/v1/customers', { metadata: { a: 1 } })
            .expect(400)
        ).body.error.param,
      ).toBe('metadata');
      const unknown = await api().post('/v1/customers', { emial: 'typo@example.test' }).expect(400);
      expect(unknown.body.error.message).toBe('Received unknown parameter: emial');
    });

    it("another merchant's customer is a 404", async () => {
      const other = await createMerchant(app);
      const theirs = await api(other).post('/v1/customers', { name: 'Theirs' }).expect(201);
      await api().get(`/v1/customers/${theirs.body.id}`).expect(404);
      expect((await api().get('/v1/customers').expect(200)).body.data).toEqual([]);
    });
  });

  describe('payment methods', () => {
    it('tokenizes a test card and keeps only brand, last 4 and expiry', async () => {
      const res = await api()
        .post('/v1/payment_methods', {
          card: { number: '4242 4242 4242 4242', exp_month: 4, exp_year: 2031, cvc: '314' },
        })
        .expect(201);
      expect(res.body).toMatchObject({
        object: 'payment_method',
        token: expect.stringMatching(/^tok_/),
        card: { brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2031 },
      });
    });

    it('the full card number and CVC are nowhere in the database', async () => {
      const number = '5555555555554444';
      const pm = await card(number);
      await api()
        .post('/v1/payment_intents', { amount: 5000, currency: 'usd', payment_method: pm })
        .expect(201);

      const tables: { tablename: string }[] = await owner.query(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
      );
      for (const { tablename } of tables) {
        const rows: { t: string }[] = await owner.query(
          `SELECT row_to_json(x)::text AS t FROM "${tablename}" x`,
        );
        for (const { t } of rows) {
          expect(t).not.toContain(number);
          expect(t).not.toContain('"cvc"');
        }
      }
    });

    it('refuses a number that fails Luhn (402 card_error) without echoing it', async () => {
      const res = await api()
        .post('/v1/payment_methods', {
          card: { number: '4242424242424241', exp_month: 12, exp_year: 2034, cvc: '123' },
        })
        .expect(402);
      expect(res.body.error).toMatchObject({
        type: 'card_error',
        code: 'incorrect_number',
        param: 'card.number',
      });
      expect(JSON.stringify(res.body)).not.toContain('4242424242424241');
    });

    it('refuses expired cards, bad CVCs and missing fields', async () => {
      const expired = await api()
        .post('/v1/payment_methods', {
          card: { number: '4242424242424242', exp_month: 1, exp_year: 2020, cvc: '123' },
        })
        .expect(402);
      expect(expired.body.error.code).toBe('invalid_expiry_year');
      const cvc = await api()
        .post('/v1/payment_methods', {
          card: { number: '4242424242424242', exp_month: 1, exp_year: 2034, cvc: '12' },
        })
        .expect(400);
      expect(cvc.body.error.param).toBe('card.cvc');
      expect((await api().post('/v1/payment_methods', {}).expect(400)).body.error.param).toBe(
        'card',
      );
    });
  });

  describe('payment intents', () => {
    it('creates in requires_payment_method, or requires_confirmation when a card is given', async () => {
      expect((await intent()).status).toBe('requires_payment_method');
      expect((await intent({ payment_method: await card('4242424242424242') })).status).toBe(
        'requires_confirmation',
      );
    });

    it.each([
      [{ amount: 49 }, 'amount_too_small', 'amount'],
      [{ amount: 100_000_000 }, 'amount_too_large', 'amount'],
      [{ amount: 10.5 }, 'amount_invalid', 'amount'],
      [{ amount: '1000' }, 'amount_invalid', 'amount'],
      [{ currency: 'eur' }, 'currency_unsupported', 'currency'],
    ])('rejects %o with %s', async (override, code, param) => {
      const res = await api()
        .post('/v1/payment_intents', { amount: 10_000, currency: 'usd', ...override })
        .expect(400);
      expect(res.body.error).toMatchObject({ code, param });
    });

    it('confirm with 4242 succeeds and posts exactly the Section 5.2 entries', async () => {
      const pi = await intent({ payment_method: await card('4242424242424242') });
      const res = await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(200);

      expect(res.body).toMatchObject({
        status: 'succeeded',
        fee_amount: 320,
        net_amount: 9_680,
        last_payment_error: null,
      });
      expect(res.body.processor_reference).toMatch(/^att_[0-9a-f]{24}$/);
      expect(await ledgerBalances(m.id)).toEqual({
        platform_cash: 10_000,
        merchant_payable: 9_680,
        platform_fee_revenue: 320,
      });

      const entries = await db.query(
        `SELECT a.code, e.direction, e.amount::int AS amount
           FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id JOIN ledger_accounts a ON a.id = e.account_id
          WHERE t.reference_id = $1 AND t.type = 'capture' ORDER BY e.id`,
        [pi.id],
      );
      expect(entries).toEqual([
        { code: 'platform_cash', direction: 'debit', amount: 10_000 },
        { code: 'merchant_payable', direction: 'credit', amount: 9_680 },
        { code: 'platform_fee_revenue', direction: 'credit', amount: 320 },
      ]);
      const events = await api().get('/v1/events?type=payment_intent.succeeded').expect(200);
      expect(events.body.data[0].data.object).toMatchObject({ id: pi.id, status: 'succeeded' });
    });

    it('confirm can attach the payment method in the same call', async () => {
      const pi = await intent();
      const res = await api()
        .post(`/v1/payment_intents/${pi.id}/confirm`, {
          payment_method: await card('5555555555554444'),
        })
        .expect(200);
      expect(res.body.status).toBe('succeeded');
    });

    it.each([
      ['4000000000000002', 'card_declined', 'Your card was declined.'],
      ['4000000000009995', 'insufficient_funds', 'Your card has insufficient funds.'],
      ['4000000000000069', 'expired_card', 'Your card has expired.'],
    ])(
      'card %s is declined with %s, posts nothing, and can be retried',
      async (number, code, message) => {
        const pi = await intent({ payment_method: await card(number) });
        const res = await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(200);

        expect(res.body).toMatchObject({
          status: 'requires_payment_method',
          payment_method: null,
          last_payment_error: { code, message },
        });
        expect(await count(`SELECT count(*) FROM ledger_transactions`)).toBe(0);
        const failed = await api().get('/v1/events?type=payment_intent.payment_failed').expect(200);
        expect(failed.body.data).toHaveLength(1);

        // A second attempt with a good card succeeds; the error is cleared.
        const retry = await api()
          .post(`/v1/payment_intents/${pi.id}/confirm`, {
            payment_method: await card('4242424242424242'),
          })
          .expect(200);
        expect(retry.body).toMatchObject({ status: 'succeeded', last_payment_error: null });
      },
    );

    it('a processor error leaves the intent in processing with no ledger entries', async () => {
      const pi = await intent({ payment_method: await card('4000000000000119') });
      const res = await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(200);
      expect(res.body.status).toBe('processing');
      expect(await count(`SELECT count(*) FROM ledger_transactions`)).toBe(0);
      expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(0);

      const again = await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(409);
      expect(again.body.error.code).toBe('payment_intent_unexpected_state');
      await api().post(`/v1/payment_intents/${pi.id}/cancel`).expect(409);
    });

    it('any other Luhn-valid number approves, with the brand from its first digit', async () => {
      const pm = await api()
        .post('/v1/payment_methods', {
          card: { number: '6011111111111117', exp_month: 12, exp_year: 2034, cvc: '123' },
        })
        .expect(201);
      expect(pm.body.card.brand).toBe('discover');
      const pi = await intent({ payment_method: pm.body.id });
      expect(
        (await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(200)).body.status,
      ).toBe('succeeded');
    });

    it('refuses illegal transitions with 409', async () => {
      const noCard = await intent();
      const res = await api().post(`/v1/payment_intents/${noCard.id}/confirm`).expect(409);
      expect(res.body.error.message).toBe(
        'You cannot confirm this PaymentIntent because it has a status of requires_payment_method.',
      );

      const paid = await intent({ payment_method: await card('4242424242424242') });
      await api().post(`/v1/payment_intents/${paid.id}/confirm`).expect(200);
      await api().post(`/v1/payment_intents/${paid.id}/confirm`).expect(409);
      await api().post(`/v1/payment_intents/${paid.id}/cancel`).expect(409);
    });

    it('cancel works before confirmation and emits payment_intent.canceled', async () => {
      const pi = await intent();
      const res = await api().post(`/v1/payment_intents/${pi.id}/cancel`).expect(200);
      expect(res.body.status).toBe('canceled');
      await api()
        .post(`/v1/payment_intents/${pi.id}/confirm`, {
          payment_method: await card('4242424242424242'),
        })
        .expect(409);
      expect(
        (await api().get('/v1/events?type=payment_intent.canceled').expect(200)).body.data,
      ).toHaveLength(1);
    });

    it('increments the version on every change', async () => {
      const pi = await intent({ payment_method: await card('4242424242424242') });
      await api().post(`/v1/payment_intents/${pi.id}/confirm`).expect(200);
      const [row] = await db.query(`SELECT version FROM payment_intents WHERE id = $1`, [pi.id]);
      expect(row.version).toBe(3); // created 1 → processing 2 → succeeded 3
    });

    it('tenant isolation: other merchants cannot see, confirm or use objects', async () => {
      const other = await createMerchant(app);
      const theirCard = await card('4242424242424242', other);
      const theirIntent = await intent({ payment_method: theirCard }, other);

      await api().get(`/v1/payment_intents/${theirIntent.id}`).expect(404);
      await api().post(`/v1/payment_intents/${theirIntent.id}/confirm`).expect(404);
      await api().post(`/v1/payment_intents/${theirIntent.id}/cancel`).expect(404);
      const res = await api()
        .post('/v1/payment_intents', { amount: 1000, currency: 'usd', payment_method: theirCard })
        .expect(400);
      expect(res.body.error).toMatchObject({ code: 'resource_missing', param: 'payment_method' });
      await api(other).post('/v1/customers', { name: 'Theirs' }).expect(201);
      const [theirEvent] = (await api(other).get('/v1/events').expect(200)).body.data;
      await api().get(`/v1/events/${theirEvent.id}`).expect(404);
    });

    it('lists with status and created filters and paginates', async () => {
      const pm = await card('4242424242424242');
      const a = await intent({ payment_method: pm });
      await api().post(`/v1/payment_intents/${a.id}/confirm`).expect(200);
      await intent();
      await intent();

      const succeeded = await api().get('/v1/payment_intents?status=succeeded').expect(200);
      expect(succeeded.body.data.map((p: { id: string }) => p.id)).toEqual([a.id]);

      const now = Math.floor(Date.now() / 1000);
      expect(
        (
          await api()
            .get(`/v1/payment_intents?created[gte]=${now - 60}`)
            .expect(200)
        ).body.data,
      ).toHaveLength(3);
      expect(
        (
          await api()
            .get(`/v1/payment_intents?created[lte]=${now - 60}`)
            .expect(200)
        ).body.data,
      ).toHaveLength(0);

      const page = await api().get('/v1/payment_intents?limit=2').expect(200);
      expect(page.body).toMatchObject({ has_more: true });
      const rest = await api()
        .get(`/v1/payment_intents?limit=2&starting_after=${page.body.data[1].id}`)
        .expect(200);
      expect(rest.body).toMatchObject({ has_more: false });
      expect(rest.body.data).toHaveLength(1);
      await api().get('/v1/payment_intents?status=paid').expect(400);
    });

    it('100 parallel confirms of one intent with different keys: exactly one charge, the rest 409', async () => {
      const pi = await intent({ payment_method: await card('4242424242424242') });
      const results = await Promise.all(
        Array.from({ length: 100 }, () => api().post(`/v1/payment_intents/${pi.id}/confirm`)),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(99);
      expect(await count(`SELECT count(*) FROM processor_charges`)).toBe(1);
      expect(await count(`SELECT count(*) FROM ledger_transactions WHERE type = 'capture'`)).toBe(
        1,
      );
      expect((await ledgerBalances(m.id)).merchant_payable).toBe(9_680);
    });
  });
});
