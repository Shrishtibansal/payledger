import { INestApplication } from '@nestjs/common';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { JobScheduler } from '../src/jobs/job-scheduler.service';
import { WebhookDispatcher } from '../src/webhooks/webhook-dispatcher.service';
import { SIGNATURE_HEADER, verifyWebhookSignature } from '../src/webhooks/signature';
import { createMerchant, paidIntent, TestMerchant } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

interface Received {
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  json: { id: string; type: string; data: { object: { id?: string } } };
}

/** A real HTTP server standing in for the merchant's webhook receiver. */
class Receiver {
  received: Received[] = [];
  respond: (res: http.ServerResponse) => void = (res) => res.writeHead(200).end('ok');
  private server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      this.received.push({ headers: req.headers, rawBody: raw, json: JSON.parse(raw) });
      this.respond(res);
    });
  });
  url = '';

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/hook`;
  }
  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

describe('Webhooks (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  let m: TestMerchant;
  const receiver = new Receiver();

  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, merchant = m) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${merchant.apiKey}`);
  const dispatcher = () => app.get(WebhookDispatcher);
  const delivery = async (where = 'TRUE') =>
    (await db.query(`SELECT * FROM webhook_deliveries WHERE ${where}`))[0];

  async function endpoint(events: string[] = ['*'], url = receiver.url) {
    const res = await call('post', '/v1/webhook_endpoints')
      .send({ url, enabled_events: events })
      .expect(201);
    return res.body as { id: string; secret: string };
  }

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    // Local receivers are allowed here (like development); a second app below checks production rules.
    app = await createTestApp({ allowPrivateWebhookUrls: true, webhookTimeoutMs: 300 });
    await receiver.start();
  });
  afterAll(async () => {
    await receiver.stop();
    await app.close();
    await db.destroy();
    await owner.destroy();
  });
  beforeEach(async () => {
    await resetDatabase(owner);
    receiver.received = [];
    receiver.respond = (res) => res.writeHead(200).end('ok');
    m = await createMerchant(app);
  });

  describe('endpoints', () => {
    it('shows the signing secret once; lists, updates and deletes with audit rows', async () => {
      const created = await endpoint(['payment_intent.succeeded']);
      expect(created.secret).toMatch(/^whsec_[0-9A-Za-z]{43}$/);

      const list = await call('get', '/v1/webhook_endpoints').expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(created.secret);

      const updated = await call('patch', `/v1/webhook_endpoints/${created.id}`)
        .send({ enabled_events: ['refund.created'], disabled: true })
        .expect(200);
      expect(updated.body).toMatchObject({
        enabled_events: ['refund.created'],
        status: 'disabled',
      });

      await call('delete', `/v1/webhook_endpoints/${created.id}`).expect(200);
      await call('get', `/v1/webhook_endpoints/${created.id}`).expect(404);
      const actions = (
        await db.query(
          `SELECT action FROM audit_log WHERE action LIKE 'webhook%' ORDER BY created_at`,
        )
      ).map((r: { action: string }) => r.action);
      expect(actions).toEqual([
        'webhook_endpoint.created',
        'webhook_endpoint.updated',
        'webhook_endpoint.deleted',
      ]);
    });

    it('validates event names', async () => {
      const res = await call('post', '/v1/webhook_endpoints')
        .send({ url: receiver.url, enabled_events: ['payment.made'] })
        .expect(400);
      expect(res.body.error.param).toBe('enabled_events');
    });

    it("another merchant's endpoint and deliveries are 404", async () => {
      const mine = await endpoint();
      const other = await createMerchant(app);
      await call('get', `/v1/webhook_endpoints/${mine.id}`, other).expect(404);
      await call('get', `/v1/webhook_endpoints/${mine.id}/deliveries`, other).expect(404);
      await call('post', '/v1/customers').send({ name: 'x' }).expect(201);
      const d = await delivery();
      await call('post', `/v1/webhook_deliveries/${d.id}/retry`, other).expect(404);
    });
  });

  describe('delivery', () => {
    it('a successful payment is delivered once, signed, and verifiable with the helper', async () => {
      const ep = await endpoint(['payment_intent.succeeded']);
      const pi = await paidIntent(app, m);

      // The delivery row was written in the payment's own transaction (the outbox).
      expect(await delivery()).toMatchObject({ status: 'pending', attempt_count: 0 });
      expect(await dispatcher().runOnce()).toBe(1);

      expect(receiver.received).toHaveLength(1);
      const got = receiver.received[0];
      expect(got.json).toMatchObject({
        type: 'payment_intent.succeeded',
        data: { object: { id: pi.id } },
      });
      expect(
        verifyWebhookSignature(
          got.rawBody,
          got.headers[SIGNATURE_HEADER.toLowerCase()] as string,
          ep.secret,
        ),
      ).toBe(true);
      expect(got.headers['payledger-event-id']).toBe(got.json.id);
      expect(await delivery()).toMatchObject({
        status: 'succeeded',
        attempt_count: 1,
        last_response_status: 200,
      });

      expect(await dispatcher().runOnce()).toBe(0); // nothing sent twice
    });

    it('only subscribed, enabled, not-deleted endpoints get deliveries', async () => {
      await endpoint(['refund.created']);
      const disabled = await endpoint(['*']);
      await call('patch', `/v1/webhook_endpoints/${disabled.id}`)
        .send({ disabled: true })
        .expect(200);
      await paidIntent(app, m);
      expect(await db.query(`SELECT 1 FROM webhook_deliveries`)).toHaveLength(0);
    });

    it('a rolled-back business change produces no event and no delivery', async () => {
      await endpoint(['refund.created']);
      const pi = await paidIntent(app, m);
      await call('post', '/v1/refunds')
        .set('Idempotency-Key', randomUUID())
        .send({ payment_intent: pi.id, amount: 999_999 })
        .expect(400);
      expect(await db.query(`SELECT 1 FROM events WHERE type = 'refund.created'`)).toHaveLength(0);
      expect(await db.query(`SELECT 1 FROM webhook_deliveries`)).toHaveLength(0);
    });

    it('a failure is scheduled for retry in 10 s ±20 % and stores at most 2 KB of the response', async () => {
      await endpoint();
      receiver.respond = (res) => res.writeHead(500).end('x'.repeat(5000));
      await call('post', '/v1/customers').send({ name: 'A' }).expect(201);
      await dispatcher().runOnce();

      const d = await delivery();
      expect(d).toMatchObject({ status: 'failed', attempt_count: 1, last_response_status: 500 });
      expect(Buffer.byteLength(d.last_response_body)).toBeLessThanOrEqual(2048);
      const delayMs = new Date(d.next_attempt_at).getTime() - new Date(d.last_attempt_at).getTime();
      expect(delayMs).toBeGreaterThanOrEqual(8_000 - 50);
      expect(delayMs).toBeLessThanOrEqual(12_000 + 50);
      expect(await dispatcher().runOnce()).toBe(0); // not due yet
    });

    it('redirects are not followed and timeouts count as failures', async () => {
      await endpoint();
      receiver.respond = (res) => res.writeHead(302, { Location: 'http://169.254.169.254/' }).end();
      await call('post', '/v1/customers').send({ name: 'A' }).expect(201);
      await dispatcher().runOnce();
      expect(await delivery()).toMatchObject({
        status: 'failed',
        last_response_status: 302,
        last_error: 'Redirects are not followed',
      });
      expect(receiver.received).toHaveLength(1);

      receiver.respond = (res) => setTimeout(() => res.writeHead(200).end(), 1_000);
      await db.query(`UPDATE webhook_deliveries SET next_attempt_at = now()`);
      await dispatcher().runOnce();
      expect((await delivery()).last_error).toMatch(/Timed out/);
    });

    it('after the 8th failed attempt the delivery is dead; Resend revives it', async () => {
      await endpoint();
      receiver.respond = (res) => res.writeHead(503).end();
      await call('post', '/v1/customers').send({ name: 'A' }).expect(201);
      await db.query(`UPDATE webhook_deliveries SET attempt_count = 7`);
      await dispatcher().runOnce();
      const dead = await delivery();
      expect(dead).toMatchObject({ status: 'dead', attempt_count: 8, next_attempt_at: null });

      receiver.respond = (res) => res.writeHead(204).end();
      const retried = await call('post', `/v1/webhook_deliveries/${dead.id}/retry`).expect(200);
      expect(retried.body.status).toBe('pending');
      await dispatcher().runOnce();
      expect(await delivery()).toMatchObject({ status: 'succeeded', attempt_count: 9 });
    });

    it('deleting an endpoint stops its pending deliveries', async () => {
      const ep = await endpoint();
      await call('post', '/v1/customers').send({ name: 'A' }).expect(201);
      await call('delete', `/v1/webhook_endpoints/${ep.id}`).expect(200);
      expect(await dispatcher().runOnce()).toBe(0);
      expect(await delivery()).toMatchObject({ status: 'dead', last_error: 'Endpoint deleted' });
    });

    it('"Send test event" delivers a test.webhook event to that endpoint only', async () => {
      const a = await endpoint();
      await endpoint();
      const res = await call('post', `/v1/webhook_endpoints/${a.id}/test`).expect(200);
      expect(res.body.event.type).toBe('test.webhook');
      await dispatcher().runOnce();
      expect(receiver.received).toHaveLength(1);
      expect(receiver.received[0].json.type).toBe('test.webhook');

      const deliveries = await call('get', `/v1/webhook_endpoints/${a.id}/deliveries`).expect(200);
      expect(deliveries.body.data[0]).toMatchObject({
        event_type: 'test.webhook',
        status: 'succeeded',
        attempt_count: 1,
      });
    });

    it('two workers running at the same time never send the same delivery twice', async () => {
      await endpoint();
      for (let i = 0; i < 30; i++)
        await call('post', '/v1/customers')
          .send({ name: `C${i}` })
          .expect(201);

      let sent = 0;
      for (let round = 0; round < 5; round++) {
        const [a, b] = await Promise.all([dispatcher().runOnce(20), dispatcher().runOnce(20)]);
        sent += a + b;
      }
      expect(sent).toBe(30);
      const ids = receiver.received.map((r) => r.json.id);
      expect(ids).toHaveLength(30);
      expect(new Set(ids).size).toBe(30);
    });
  });

  describe('scheduler', () => {
    it('an exclusive job is skipped while another worker holds its advisory lock', async () => {
      const scheduler = app.get(JobScheduler);
      const job = scheduler.registered.find((j) => j.name === 'payout-settlement')!;
      const runner = owner.createQueryRunner();
      await runner.connect();
      try {
        await runner.query(`SELECT pg_advisory_lock(hashtext('payledger:payout-settlement'))`);
        expect(await scheduler.runJob(job)).toBe('skipped');
        await runner.query(`SELECT pg_advisory_unlock(hashtext('payledger:payout-settlement'))`);
        expect(await scheduler.runJob(job)).toBe(0);
      } finally {
        await runner.release();
      }
    });
  });
});

describe('Webhooks SSRF rules (production settings)', () => {
  let app: INestApplication;
  let owner: DataSource;
  let db: DataSource;
  let m: TestMerchant;

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp({ allowPrivateWebhookUrls: false });
    await resetDatabase(owner);
    m = await createMerchant(app);
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
    await owner.destroy();
  });

  it.each([
    'http://127.0.0.1:8080/hook',
    'http://localhost/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://10.1.2.3/hook',
    'http://[::1]/hook',
    'ftp://example.test/hook',
  ])('refuses %s', async (url) => {
    const res = await request(app.getHttpServer())
      .post('/v1/webhook_endpoints')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .send({ url, enabled_events: ['*'] })
      .expect(400);
    expect(res.body.error).toMatchObject({ code: 'url_invalid', param: 'url' });
  });

  it('re-checks at send time: a stored private URL is never contacted', async () => {
    // Simulate a URL that passed the check earlier (e.g. DNS changed since).
    const [ep] = await owner.query(
      `INSERT INTO webhook_endpoints (merchant_id, url, secret, enabled_events)
       VALUES ($1, 'http://127.0.0.1:9/hook', 'whsec_x', '{*}') RETURNING id`,
      [m.id],
    );
    await request(app.getHttpServer())
      .post('/v1/customers')
      .set('Authorization', `Bearer ${m.apiKey}`)
      .send({})
      .expect(201);
    await app.get(WebhookDispatcher).runOnce();
    const [d] = await db.query(
      `SELECT status, last_error FROM webhook_deliveries WHERE endpoint_id = $1`,
      [ep.id],
    );
    expect(d.status).toBe('failed');
    expect(d.last_error).toMatch(/private address/);
  });
});
