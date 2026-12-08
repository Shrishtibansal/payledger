import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

export interface TestMerchant {
  id: string;
  email: string;
  password: string;
  token: string; // dashboard JWT
  apiKey: string; // sk_test_...
  apiKeyId: string;
}

/** Registers a merchant through the real API and gives it one API key. */
export async function createMerchant(
  app: INestApplication,
  name = 'Test Shop',
): Promise<TestMerchant> {
  const email = `m-${randomUUID()}@example.test`;
  const password = 'a-long-test-password';
  const reg = await request(app.getHttpServer())
    .post('/auth/register')
    .send({ name, email, password })
    .expect(201);
  const token: string = reg.body.token;
  const key = await request(app.getHttpServer())
    .post('/dashboard/api-keys')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'test key' })
    .expect(201);
  return {
    id: reg.body.merchant.id,
    email,
    password,
    token,
    apiKey: key.body.secret,
    apiKeyId: key.body.id,
  };
}

/** Polls until `check` returns a truthy value (for writes that happen after the response). */
export async function eventually<T>(
  check: () => Promise<T | undefined | null | false>,
  timeoutMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condition not met in time');
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A succeeded payment for `merchant` (card 4242), confirmed through the real API. */
export async function paidIntent(
  app: INestApplication,
  merchant: TestMerchant,
  amount = 10_000,
  currency = 'usd',
): Promise<{ id: string; fee_amount: number; net_amount: number }> {
  const auth = { Authorization: `Bearer ${merchant.apiKey}` };
  const server = app.getHttpServer();
  const pm = await request(server)
    .post('/v1/payment_methods')
    .set(auth)
    .send({ card: { number: '4242424242424242', exp_month: 12, exp_year: 2034, cvc: '123' } })
    .expect(201);
  const pi = await request(server)
    .post('/v1/payment_intents')
    .set(auth)
    .send({ amount, currency, payment_method: pm.body.id })
    .expect(201);
  const confirmed = await request(server)
    .post(`/v1/payment_intents/${pi.body.id}/confirm`)
    .set(auth)
    .set('Idempotency-Key', randomUUID())
    .expect(200);
  if (confirmed.body.status !== 'succeeded') throw new Error('payment did not succeed');
  return confirmed.body;
}
