import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { createMerchant, eventually } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

describe('Merchants, auth and API keys (integration)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp({ rateLimitPerMinute: 5 });
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
    await owner.destroy();
  });
  beforeEach(() => resetDatabase(owner));

  describe('register and login', () => {
    it('registers, stores an argon2id hash (never the password) and returns a token', async () => {
      const res = await http()
        .post('/auth/register')
        .send({ name: 'Acme', email: 'Owner@Example.TEST', password: 'a-long-password' })
        .expect(201);

      expect(res.body).toMatchObject({
        token_type: 'Bearer',
        expires_in: 900,
        merchant: {
          object: 'merchant',
          name: 'Acme',
          email: 'owner@example.test',
          role: 'merchant',
        },
      });
      const [row] = await db.query(`SELECT password_hash FROM merchants`);
      expect(row.password_hash).toMatch(/^\$argon2id\$/);
      expect(row.password_hash).not.toContain('a-long-password');
    });

    it('refuses a duplicate email (any case) with 409 email_taken', async () => {
      const body = { name: 'A', email: 'dup@example.test', password: 'a-long-password' };
      await http().post('/auth/register').send(body).expect(201);
      const res = await http()
        .post('/auth/register')
        .send({ ...body, email: 'DUP@example.test' })
        .expect(409);
      expect(res.body.error).toMatchObject({ code: 'email_taken', param: 'email' });
    });

    it('validates the input', async () => {
      const res = await http()
        .post('/auth/register')
        .send({ name: 'A', email: 'not-an-email', password: 'short' })
        .expect(400);
      expect(res.body.error).toMatchObject({ type: 'invalid_request', param: 'email' });
    });

    it('logs in with the right password, same error for wrong password and unknown email', async () => {
      const m = await createMerchant(app);
      const ok = await http()
        .post('/auth/login')
        .send({ email: m.email, password: m.password })
        .expect(200);
      expect(ok.body.token).toEqual(expect.any(String));

      const wrong = await http()
        .post('/auth/login')
        .send({ email: m.email, password: 'wrong-password' })
        .expect(401);
      const unknown = await http()
        .post('/auth/login')
        .send({ email: 'nobody@example.test', password: 'wrong-password' })
        .expect(401);
      expect(wrong.body.error.message).toBe(unknown.body.error.message);
      expect(wrong.body.error.code).toBe('invalid_credentials');
    });

    it('GET /me needs a valid token', async () => {
      const m = await createMerchant(app);
      const me = await http().get('/me').set('Authorization', `Bearer ${m.token}`).expect(200);
      expect(me.body).toMatchObject({ id: m.id, email: m.email });

      await http().get('/me').expect(401);
      const bad = await http().get('/me').set('Authorization', 'Bearer not.a.jwt').expect(401);
      expect(bad.body.error.type).toBe('authentication_error');
      // An API key is not a dashboard session.
      await http().get('/me').set('Authorization', `Bearer ${m.apiKey}`).expect(401);
    });

    it('a disabled merchant is locked out immediately, even with a valid token', async () => {
      const m = await createMerchant(app);
      await owner.query(`UPDATE merchants SET status = 'disabled' WHERE id = $1`, [m.id]);
      await http().get('/me').set('Authorization', `Bearer ${m.token}`).expect(401);
      await http().get('/v1/account').set('Authorization', `Bearer ${m.apiKey}`).expect(401);
    });
  });

  describe('API keys', () => {
    it('shows the secret once and stores only its SHA-256 hash', async () => {
      const m = await createMerchant(app);
      expect(m.apiKey).toMatch(/^sk_test_[0-9A-Za-z]{43}$/);

      const [row] = await db.query(`SELECT prefix, last4, key_hash FROM api_keys WHERE id = $1`, [
        m.apiKeyId,
      ]);
      expect(row.prefix).toBe(m.apiKey.slice(0, 12));
      expect(row.last4).toBe(m.apiKey.slice(-4));
      expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);

      const list = await http()
        .get('/dashboard/api-keys')
        .set('Authorization', `Bearer ${m.token}`)
        .expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(m.apiKey);
      expect(list.body.data[0].redacted).toBe(`${m.apiKey.slice(0, 12)}…${m.apiKey.slice(-4)}`);
    });

    it('authenticates /v1 with the key and records last_used', async () => {
      const m = await createMerchant(app);
      const res = await http()
        .get('/v1/account')
        .set('Authorization', `Bearer ${m.apiKey}`)
        .expect(200);
      expect(res.body).toMatchObject({ id: m.id, object: 'account' });
      expect(res.body.role).toBeUndefined();

      const [row] = await db.query(`SELECT last_used_at FROM api_keys WHERE id = $1`, [m.apiKeyId]);
      expect(row.last_used_at).not.toBeNull();
    });

    it('rejects missing, malformed and unknown keys without echoing the key', async () => {
      await http().get('/v1/account').expect(401);
      const unknownKey = 'sk_test_' + 'A'.repeat(39) + 'WXYZ';
      const res = await http()
        .get('/v1/account')
        .set('Authorization', `Bearer ${unknownKey}`)
        .expect(401);
      expect(res.body.error).toMatchObject({
        code: 'api_key_invalid',
        message: 'Invalid API key provided: sk_test_****WXYZ',
      });
      await http().get('/v1/account').set('Authorization', 'Bearer sk_live_nope').expect(401);
    });

    it('a revoked key stops working at once', async () => {
      const m = await createMerchant(app);
      const revoked = await http()
        .delete(`/dashboard/api-keys/${m.apiKeyId}`)
        .set('Authorization', `Bearer ${m.token}`)
        .expect(200);
      expect(revoked.body.revoked).toEqual(expect.any(Number));

      const res = await http()
        .get('/v1/account')
        .set('Authorization', `Bearer ${m.apiKey}`)
        .expect(401);
      expect(res.body.error.code).toBe('api_key_revoked');
    });
  });

  describe('tenant isolation', () => {
    it("another merchant's key is a 404, never a 403 (ids cannot be probed)", async () => {
      const a = await createMerchant(app, 'A');
      const b = await createMerchant(app, 'B');
      const res = await http()
        .delete(`/dashboard/api-keys/${a.apiKeyId}`)
        .set('Authorization', `Bearer ${b.token}`)
        .expect(404);
      expect(res.body.error.code).toBe('resource_missing');
      // A's key still works.
      await http().get('/v1/account').set('Authorization', `Bearer ${a.apiKey}`).expect(200);
      // A malformed id looks exactly like a missing one.
      await http()
        .delete('/dashboard/api-keys/not-a-uuid')
        .set('Authorization', `Bearer ${b.token}`)
        .expect(404);
    });

    it('each merchant sees only its own API keys and request logs', async () => {
      const a = await createMerchant(app, 'A');
      const b = await createMerchant(app, 'B');
      await http().get('/v1/account').set('Authorization', `Bearer ${a.apiKey}`).expect(200);
      await eventually(async () => (await db.query(`SELECT 1 FROM api_request_logs`)).length === 1);

      const keysB = await http()
        .get('/dashboard/api-keys')
        .set('Authorization', `Bearer ${b.token}`)
        .expect(200);
      expect(keysB.body.data.map((k: { id: string }) => k.id)).toEqual([b.apiKeyId]);
      const logsB = await http()
        .get('/dashboard/api-logs')
        .set('Authorization', `Bearer ${b.token}`)
        .expect(200);
      expect(logsB.body.data).toEqual([]);
    });
  });

  describe('rate limit (5 per minute in this suite)', () => {
    it('sets headers, refuses the 6th request with 429 and Retry-After, per key', async () => {
      const m = await createMerchant(app);
      for (let i = 1; i <= 5; i++) {
        const ok = await http()
          .get('/v1/account')
          .set('Authorization', `Bearer ${m.apiKey}`)
          .expect(200);
        expect(ok.headers['x-ratelimit-limit']).toBe('5');
        expect(ok.headers['x-ratelimit-remaining']).toBe(String(5 - i));
      }
      const limited = await http()
        .get('/v1/account')
        .set('Authorization', `Bearer ${m.apiKey}`)
        .expect(429);
      expect(limited.body.error).toMatchObject({ type: 'rate_limit_error', code: 'rate_limited' });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

      // Another merchant's key has its own budget.
      const other = await createMerchant(app);
      await http().get('/v1/account').set('Authorization', `Bearer ${other.apiKey}`).expect(200);
    });
  });

  describe('audit log and API request logs', () => {
    it('writes audit rows for register, login, key creation and revocation, with request ids', async () => {
      const m = await createMerchant(app);
      await http().post('/auth/login').send({ email: m.email, password: m.password }).expect(200);
      await http()
        .delete(`/dashboard/api-keys/${m.apiKeyId}`)
        .set('Authorization', `Bearer ${m.token}`)
        .set('X-Request-Id', 'req_audit_test_1')
        .expect(200);

      const rows = await db.query(
        `SELECT action, actor, entity_id, request_id FROM audit_log ORDER BY created_at`,
      );
      expect(rows.map((r: { action: string }) => r.action)).toEqual([
        'merchant.registered',
        'api_key.created',
        'login',
        'api_key.revoked',
      ]);
      expect(rows[3]).toMatchObject({
        actor: `merchant:${m.id}`,
        entity_id: m.apiKeyId,
        request_id: 'req_audit_test_1',
      });
    });

    it('the audit log is append-only for the app role and for the owner', async () => {
      await createMerchant(app);
      await expect(db.query(`DELETE FROM audit_log`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(owner.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
    });

    it('logs /v1 requests (method, path, status, duration; never the query string) and paginates them', async () => {
      const m = await createMerchant(app);
      for (let i = 0; i < 3; i++) {
        await http()
          .get('/v1/account?secret=hide-me')
          .set('Authorization', `Bearer ${m.apiKey}`)
          .expect(200);
      }
      await eventually(async () => (await db.query(`SELECT 1 FROM api_request_logs`)).length === 3);

      const page1 = await http()
        .get('/dashboard/api-logs?limit=2')
        .set('Authorization', `Bearer ${m.token}`)
        .expect(200);
      expect(page1.body).toMatchObject({ object: 'list', has_more: true });
      expect(page1.body.data).toHaveLength(2);
      expect(page1.body.data[0]).toMatchObject({ method: 'GET', path: '/v1/account', status: 200 });

      const page2 = await http()
        .get(`/dashboard/api-logs?limit=2&starting_after=${page1.body.data[1].id}`)
        .set('Authorization', `Bearer ${m.token}`)
        .expect(200);
      expect(page2.body.has_more).toBe(false);
      expect(page2.body.data).toHaveLength(1);
      const allIds = [...page1.body.data, ...page2.body.data].map((l: { id: string }) => l.id);
      expect(new Set(allIds).size).toBe(3);
    });

    it('rejects bad pagination parameters', async () => {
      const m = await createMerchant(app);
      const auth = { Authorization: `Bearer ${m.token}` };
      expect(
        (await http().get('/dashboard/api-logs?limit=0').set(auth).expect(400)).body.error.param,
      ).toBe('limit');
      expect(
        (await http().get('/dashboard/api-logs?limit=101').set(auth).expect(400)).body.error.param,
      ).toBe('limit');
      const other = await createMerchant(app);
      await http().get('/v1/account').set('Authorization', `Bearer ${other.apiKey}`).expect(200);
      const [log] = await eventually(async () => {
        const rows = await db.query(`SELECT id FROM api_request_logs`);
        return rows.length ? rows : null;
      });
      // Another merchant's id cannot be used as a cursor.
      const res = await http()
        .get(`/dashboard/api-logs?starting_after=${log.id}`)
        .set(auth)
        .expect(400);
      expect(res.body.error.param).toBe('starting_after');
    });
  });
});
