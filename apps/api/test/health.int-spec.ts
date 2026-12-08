import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './setup/test-app';

describe('Health and request plumbing (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health/live is ok', async () => {
    const res = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /health/ready checks the database', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready').expect(200);
    expect(res.body).toEqual({ status: 'ok', database: 'ok' });
  });

  it('every response carries a generated X-Request-Id', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(/^req_[a-f0-9]{24}$/);
  });

  it('a safe client-supplied X-Request-Id is echoed back', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'client-trace-123');
    expect(res.headers['x-request-id']).toBe('client-trace-123');
  });

  it('an unsafe X-Request-Id is replaced', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'bad id\twith spaces');
    expect(res.headers['x-request-id']).toMatch(/^req_/);
  });

  it('unknown routes use the standard error shape with the request id', async () => {
    const res = await request(app.getHttpServer()).get('/nope').expect(404);
    expect(res.body).toEqual({
      error: {
        type: 'invalid_request',
        code: 'route_not_found',
        message: expect.any(String),
        request_id: res.headers['x-request-id'],
      },
    });
  });

  it('malformed JSON is a 400 invalid_json, not a 500', async () => {
    const res = await request(app.getHttpServer())
      .post('/health/live')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_json');
  });

  it('bodies over 100 KB are refused with 413', async () => {
    const res = await request(app.getHttpServer())
      .post('/health/live')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(110 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });
  it('serves an OpenAPI document with errors, idempotency headers and summaries', async () => {
    const doc = (await request(app.getHttpServer()).get('/docs-json').expect(200)).body;
    const confirm = doc.paths['/v1/payment_intents/{id}/confirm'].post;
    expect(confirm.summary).toMatch(/Confirm/);
    expect(Object.keys(confirm.responses)).toEqual(
      expect.arrayContaining(['200', '400', '401', '404', '409', '422', '429']),
    );
    expect(confirm.parameters).toContainEqual(
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: true }),
    );
    expect(doc.components.schemas.Error.properties.error.required).toContain('request_id');
    const list = doc.paths['/v1/payment_intents'].get.parameters.map(
      (p: { name: string }) => p.name,
    );
    expect(list).toEqual(expect.arrayContaining(['limit', 'starting_after', 'status', 'customer']));
    // Every /v1 operation documents the auth failure.
    for (const item of Object.entries(doc.paths).filter(([path]) => path.startsWith('/v1'))) {
      for (const op of Object.values(item[1] as Record<string, { responses: object }>)) {
        expect(op.responses).toHaveProperty('401');
      }
    }
  });
});
