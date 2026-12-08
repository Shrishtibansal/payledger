import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { PayoutsService } from '../src/payouts/payouts.service';
import { WebhookDispatcher } from '../src/webhooks/webhook-dispatcher.service';
import { SIGNATURE_HEADER, verifyWebhookSignature } from '../src/webhooks/signature';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

/**
 * Section 13 E2E: the whole merchant journey over HTTP, the way a real integration sees it.
 * register → API key → customer → card → payment intent → confirm → signed webhook verified by
 * the merchant's own code → refund → payout settled → reconciliation passes.
 * Only the background jobs are triggered by hand (instead of waiting for their timers).
 */
describe('End-to-end merchant journey (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  const hooks: { rawBody: string; signature: string | undefined }[] = [];
  const receiver = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      hooks.push({
        rawBody: raw,
        signature: req.headers[SIGNATURE_HEADER.toLowerCase()] as string,
      });
      res.writeHead(200).end('ok');
    });
  });

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp({ allowPrivateWebhookUrls: true, payoutDelaySeconds: 0 });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    await resetDatabase(owner);
  });
  afterAll(async () => {
    receiver.closeAllConnections();
    await new Promise((resolve) => receiver.close(resolve));
    await app.close();
    await db.destroy();
    await owner.destroy();
  });

  it('takes a merchant from sign-up to a reconciled payout', async () => {
    const http_ = () => request(app.getHttpServer());

    // 1. Sign up in the dashboard and create a secret key.
    const signup = await http_()
      .post('/auth/register')
      .send({ name: 'E2E Shop', email: 'e2e@example.test', password: 'e2e-password-123' })
      .expect(201);
    const session = { Authorization: `Bearer ${signup.body.token}` };
    const key = await http_()
      .post('/dashboard/api-keys')
      .set(session)
      .send({ name: 'server' })
      .expect(201);
    expect(key.body.secret).toMatch(/^sk_test_/);
    const sk = { Authorization: `Bearer ${key.body.secret}` };

    // 2. Register a webhook endpoint; keep the signing secret.
    const port = (receiver.address() as AddressInfo).port;
    const endpoint = await http_()
      .post('/v1/webhook_endpoints')
      .set(sk)
      .send({ url: `http://127.0.0.1:${port}/hooks`, enabled_events: ['*'] })
      .expect(201);
    const signingSecret: string = endpoint.body.secret;

    // 3. Customer, card, payment intent, confirm.
    const customer = await http_()
      .post('/v1/customers')
      .set(sk)
      .send({ name: 'Test Customer', email: 'customer@example.test' })
      .expect(201);
    const card = await http_()
      .post('/v1/payment_methods')
      .set(sk)
      .send({
        card: { number: '4242424242424242', exp_month: 12, exp_year: 2034, cvc: '123' },
        customer: customer.body.id,
      })
      .expect(201);
    expect(JSON.stringify(card.body)).not.toContain('4242424242424242');
    const intent = await http_()
      .post('/v1/payment_intents')
      .set(sk)
      .send({
        amount: 20_000,
        currency: 'usd',
        customer: customer.body.id,
        payment_method: card.body.id,
      })
      .expect(201);
    const paid = await http_()
      .post(`/v1/payment_intents/${intent.body.id}/confirm`)
      .set(sk)
      .set('Idempotency-Key', randomUUID())
      .expect(200);
    // fee = 2.9% + 30 = 580 + 30
    expect(paid.body).toMatchObject({ status: 'succeeded', fee_amount: 610, net_amount: 19_390 });

    // 4. The worker delivers the webhook; the merchant verifies it with the published helper.
    await app.get(WebhookDispatcher).runOnce();
    const succeeded = hooks
      .map((h) => ({
        ...h,
        event: JSON.parse(h.rawBody) as { type: string; data: { object: { id: string } } },
      }))
      .find((h) => h.event.type === 'payment_intent.succeeded');
    expect(succeeded?.event.data.object.id).toBe(intent.body.id);
    expect(verifyWebhookSignature(succeeded!.rawBody, succeeded!.signature, signingSecret)).toBe(
      true,
    );
    expect(() =>
      verifyWebhookSignature(
        succeeded!.rawBody.replace('20000', '20001'),
        succeeded!.signature,
        signingSecret,
      ),
    ).toThrow();

    // 5. Partial refund, then a payout of what is left.
    await http_()
      .post('/v1/refunds')
      .set(sk)
      .set('Idempotency-Key', randomUUID())
      .send({ payment_intent: intent.body.id, amount: 5_000 })
      .expect(201);
    const balance = await http_().get('/v1/balance').set(sk).expect(200);
    expect(balance.body.available).toEqual([{ amount: 14_390, currency: 'usd' }]);
    const payout = await http_()
      .post('/v1/payouts')
      .set(sk)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: 14_390, currency: 'usd' })
      .expect(201);
    await app.get(PayoutsService).settleDue();
    const settled = await http_().get(`/v1/payouts/${payout.body.id}`).set(sk).expect(200);
    expect(settled.body.status).toBe('paid');
    expect((await http_().get('/v1/balance').set(sk).expect(200)).body.available).toEqual([
      { amount: 0, currency: 'usd' },
    ]);

    // 6. Every event reached the endpoint, each signed.
    await app.get(WebhookDispatcher).runOnce();
    const types = hooks.map((h) => (JSON.parse(h.rawBody) as { type: string }).type);
    expect(types).toEqual(
      expect.arrayContaining([
        'customer.created',
        'payment_intent.succeeded',
        'refund.created',
        'payout.created',
        'payout.paid',
      ]),
    );
    for (const h of hooks)
      expect(verifyWebhookSignature(h.rawBody, h.signature, signingSecret)).toBe(true);

    // 7. An admin reconciles the books: all seven checks pass.
    await owner.query(`UPDATE merchants SET role = 'admin' WHERE email = 'e2e@example.test'`);
    const run = await http_().post('/admin/reconciliation/run').set(session).expect(200);
    expect(run.body.status).toBe('passed');
    expect(run.body.checks).toHaveLength(7);
  });
});
