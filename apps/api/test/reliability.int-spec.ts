import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { FakeProcessorService } from '../src/processor/fake-processor.service';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service';
import { RecoveryService } from '../src/recovery/recovery.service';
import { createMerchant, paidIntent, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Recovery, reconciliation, admin and metrics (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;

  const v1 = (method: 'get' | 'post', path: string, merchant = m) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${merchant.apiKey}`);
  const recovery = () => app.get(RecoveryService);
  const reconcile = () => app.get(ReconciliationService).run('test');
  const failedChecks = async () =>
    (await reconcile()).checks.filter((c) => !c.passed).map((c) => c.name);

  /** An intent left in `processing` by a crash between confirm steps 1 and 3. */
  async function crashedConfirm(cardNumber: string, opts: { processorSawIt: boolean }) {
    const pm = await v1('post', '/v1/payment_methods')
      .send({ card: { number: cardNumber, exp_month: 12, exp_year: 2034, cvc: '123' } })
      .expect(201);
    const pi = await v1('post', '/v1/payment_intents')
      .send({ amount: 10_000, currency: 'usd', payment_method: pm.body.id })
      .expect(201);
    const reference = `att_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    // Step 1 committed, then the process "died" two minutes ago.
    await db.query(
      `UPDATE payment_intents SET status = 'processing', processor_reference = $2, version = version + 1,
              updated_at = now() - interval '2 minutes' WHERE id = $1`,
      [pi.body.id, reference],
    );
    // Step 2 may or may not have reached the processor before the crash.
    if (opts.processorSawIt) {
      await app
        .get(FakeProcessorService)
        .charge({ reference, token: pm.body.token, amount: 10_000n, currency: 'usd' });
    }
    return pi.body.id as string;
  }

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

  describe('stuck-payment recovery', () => {
    it('the processor charged the card before the crash: recovery completes it and posts the capture', async () => {
      const id = await crashedConfirm('4242424242424242', { processorSawIt: true });
      expect(await recovery().recoverStuck()).toBe(1);

      const pi = await v1('get', `/v1/payment_intents/${id}`).expect(200);
      expect(pi.body).toMatchObject({ status: 'succeeded', fee_amount: 320, net_amount: 9_680 });
      expect((await v1('get', '/v1/balance').expect(200)).body.available).toEqual([
        { amount: 9_680, currency: 'usd' },
      ]);
      expect(
        (await v1('get', '/v1/events?type=payment_intent.succeeded').expect(200)).body.data,
      ).toHaveLength(1);
      expect(await failedChecks()).toEqual([]);
    });

    it('the processor declined before the crash: recovery applies the decline', async () => {
      const id = await crashedConfirm('4000000000009995', { processorSawIt: true });
      await recovery().recoverStuck();
      const pi = await v1('get', `/v1/payment_intents/${id}`).expect(200);
      expect(pi.body).toMatchObject({
        status: 'requires_payment_method',
        last_payment_error: { code: 'insufficient_funds' },
      });
    });

    it('the processor never saw the charge: the intent can be retried (processing_error)', async () => {
      const id = await crashedConfirm('4242424242424242', { processorSawIt: false });
      await recovery().recoverStuck();
      const pi = await v1('get', `/v1/payment_intents/${id}`).expect(200);
      expect(pi.body).toMatchObject({
        status: 'requires_payment_method',
        last_payment_error: { code: 'processing_error' },
      });
      expect(await db.query(`SELECT 1 FROM ledger_transactions`)).toHaveLength(0);
    });

    it('the 0119 processor-error card is resolved by recovery once it is old enough', async () => {
      const pm = await v1('post', '/v1/payment_methods')
        .send({ card: { number: '4000000000000119', exp_month: 12, exp_year: 2034, cvc: '123' } })
        .expect(201);
      const pi = await v1('post', '/v1/payment_intents')
        .send({ amount: 5000, currency: 'usd', payment_method: pm.body.id })
        .expect(201);
      await v1('post', `/v1/payment_intents/${pi.body.id}/confirm`)
        .set('Idempotency-Key', randomUUID())
        .expect(200);

      expect(await recovery().recoverStuck()).toBe(0); // too recent: it may still be in flight
      await db.query(`UPDATE payment_intents SET updated_at = now() - interval '61 seconds'`);
      expect(await recovery().recoverStuck()).toBe(1);
      expect((await v1('get', `/v1/payment_intents/${pi.body.id}`).expect(200)).body.status).toBe(
        'requires_payment_method',
      );
    });

    it('recovery racing a late step 3 never captures twice', async () => {
      const id = await crashedConfirm('4242424242424242', { processorSawIt: true });
      await Promise.all([
        recovery().recoverStuck(),
        recovery().recoverStuck(),
        recovery().recoverStuck(),
      ]);
      const [{ n }] = await db.query(
        `SELECT count(*)::int AS n FROM ledger_transactions WHERE type = 'capture' AND reference_id = $1`,
        [id],
      );
      expect(n).toBe(1);
    });
  });

  describe('reconciliation', () => {
    async function busyLedger() {
      const other = await createMerchant(app);
      const a = await paidIntent(app, m, 10_000);
      await paidIntent(app, m, 2_500);
      await paidIntent(app, other, 50_000, 'inr');
      await v1('post', '/v1/refunds')
        .set('Idempotency-Key', randomUUID())
        .send({ payment_intent: a.id, amount: 1_000 })
        .expect(201);
      await v1('post', '/v1/payouts')
        .set('Idempotency-Key', randomUUID())
        .send({ amount: 3_000, currency: 'usd' })
        .expect(201);
      return a;
    }

    it('passes all 7 checks on a busy ledger and stores the run', async () => {
      await busyLedger();
      const run = await reconcile();
      expect(run.status).toBe('passed');
      expect(run.checks.map((c) => c.name)).toEqual([
        'transactions_balanced',
        'debits_equal_credits',
        'cached_balances_match',
        'accounting_equation',
        'captures_match_payments',
        'refunds_within_capture',
        'payouts_posted',
      ]);
      expect(await db.query(`SELECT status FROM reconciliation_runs`)).toEqual([
        { status: 'passed' },
      ]);
    });

    it('detects a tampered cached balance', async () => {
      await busyLedger();
      await owner.query(
        `UPDATE ledger_accounts SET balance = balance + 1 WHERE code = 'merchant_payable' AND currency = 'usd'`,
      );
      const failed = await failedChecks();
      expect(failed).toContain('cached_balances_match');
      expect(failed).toContain('accounting_equation');
    });

    it('detects a payment marked succeeded without a capture', async () => {
      await busyLedger();
      const pi = await v1('post', '/v1/payment_intents')
        .send({ amount: 700, currency: 'usd' })
        .expect(201);
      await owner.query(
        `UPDATE payment_intents SET status = 'succeeded', fee_amount = 50, net_amount = 650 WHERE id = $1`,
        [pi.body.id],
      );
      const run = await reconcile();
      const check = run.checks.find((c) => c.name === 'captures_match_payments')!;
      expect(check).toMatchObject({ passed: false, problems: 1, examples: [pi.body.id] });
    });

    it('detects a refund or payout with no ledger transaction', async () => {
      const a = await busyLedger();
      await owner.query(
        `INSERT INTO refunds (merchant_id, payment_intent_id, amount, currency) VALUES ($1, $2, 500, 'usd')`,
        [m.id, a.id],
      );
      await owner.query(
        `INSERT INTO payouts (merchant_id, amount, currency, arrival_date) VALUES ($1, 100, 'usd', now())`,
        [m.id],
      );
      expect(await failedChecks()).toEqual(['refunds_within_capture', 'payouts_posted']);
    });

    it('detects an unbalanced transaction slipped in with the triggers disabled', async () => {
      await busyLedger();
      await owner.query(`ALTER TABLE ledger_entries DISABLE TRIGGER USER`);
      try {
        await owner.query(
          `UPDATE ledger_entries SET amount = amount + 5 WHERE id = (SELECT min(id) FROM ledger_entries)`,
        );
      } finally {
        await owner.query(`ALTER TABLE ledger_entries ENABLE TRIGGER USER`);
      }
      const failed = await failedChecks();
      expect(failed).toEqual(
        expect.arrayContaining([
          'transactions_balanced',
          'debits_equal_credits',
          'cached_balances_match',
        ]),
      );
    });
  });

  describe('admin endpoints', () => {
    it('are refused to merchants (403) and work for admins', async () => {
      const merchantToken = { Authorization: `Bearer ${m.token}` };
      await request(app.getHttpServer()).get('/admin/trial-balance').set(merchantToken).expect(403);
      await request(app.getHttpServer())
        .post('/admin/reconciliation/run')
        .set(merchantToken)
        .expect(403);
      await request(app.getHttpServer()).get('/admin/trial-balance').expect(401);

      await owner.query(`UPDATE merchants SET role = 'admin' WHERE id = $1`, [m.id]);
      await paidIntent(app, m);
      const trial = await request(app.getHttpServer())
        .get('/admin/trial-balance')
        .set(merchantToken)
        .expect(200);
      expect(trial.body.currencies[0]).toMatchObject({
        currency: 'usd',
        debits: 10_000,
        credits: 10_000,
        debits_equal_credits: true,
        equation_holds: true,
        balances: { asset: 10_000, liability: 9_680, revenue: 320 },
      });

      const run = await request(app.getHttpServer())
        .post('/admin/reconciliation/run')
        .set(merchantToken)
        .expect(200);
      expect(run.body).toMatchObject({ status: 'passed', triggered_by: `merchant:${m.id}` });
      const runs = await request(app.getHttpServer())
        .get('/admin/reconciliation/runs')
        .set(merchantToken)
        .expect(200);
      expect(runs.body.data[0].id).toBe(run.body.id);
      expect(
        await db.query(`SELECT 1 FROM audit_log WHERE action = 'reconciliation.run'`),
      ).toHaveLength(1);
    });
  });

  describe('metrics', () => {
    it('exposes request timings by route pattern and business counters', async () => {
      const scrape = async () =>
        (await request(app.getHttpServer()).get('/metrics').expect(200)).text;
      const value = (text: string, series: RegExp) => Number(series.exec(text)?.[1] ?? 0);
      const succeeded = /payledger_payments_total\{status="succeeded"\} (\d+)/;
      const confirms =
        /payledger_http_request_duration_seconds_count\{method="POST",route="\/v1\/payment_intents\/:id\/confirm",status="200"\} (\d+)/;

      const before = await scrape();
      const pi = await paidIntent(app, m);
      await reconcile();
      const after = await scrape();

      // Counters are cumulative for the app's lifetime, so compare before and after.
      expect(value(after, succeeded) - value(before, succeeded)).toBe(1);
      expect(value(after, confirms) - value(before, confirms)).toBe(1);
      expect(after).toContain('payledger_reconciliation_last_status 1');
      expect(after).not.toContain(pi.id); // ids never become labels
      expect(after).toContain('process_cpu_user_seconds_total');
    });
  });
});
