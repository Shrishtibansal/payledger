import { INestApplication } from '@nestjs/common';
import fc from 'fast-check';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { platformFee, Money } from '../src/common/money/money';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service';
import { createMerchant, paidIntent } from './setup/factories';
import { openTestDataSources, resetDatabase } from './setup/db';
import { createTestApp } from './setup/test-app';

type Op =
  | { kind: 'capture'; amount: number }
  | { kind: 'refund'; pick: number; amount: number | null }
  | { kind: 'payout'; amount: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('capture' as const),
    amount: fc.integer({ min: 50, max: 50_000 }),
  }),
  fc.record({
    kind: fc.constant('refund' as const),
    pick: fc.nat(),
    amount: fc.option(fc.integer({ min: 1, max: 30_000 }), { nil: null }),
  }),
  fc.record({ kind: fc.constant('payout' as const), amount: fc.integer({ min: 1, max: 40_000 }) }),
);

/**
 * Property-based test (Section 13): for ANY sequence of captures, refunds and payouts, the API
 * agrees with a ten-line model of the rules, and every reconciliation check passes afterwards.
 * fast-check generates the sequences and, on failure, shrinks to the smallest one that fails.
 */
describe('Ledger invariants under random operation sequences (property-based)', () => {
  let app: INestApplication;
  let db: DataSource;
  let owner: DataSource;

  beforeAll(async () => {
    ({ app: db, owner } = await openTestDataSources());
    app = await createTestApp();
    await resetDatabase(owner);
  });
  afterAll(async () => {
    await app.close();
    await db.destroy();
    await owner.destroy();
  });

  it('API responses match the model and reconciliation always passes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 10 }), async (ops) => {
        const m = await createMerchant(app);
        const auth = { Authorization: `Bearer ${m.apiKey}` };
        const post = (path: string, body: object) =>
          request(app.getHttpServer())
            .post(path)
            .set(auth)
            .set('Idempotency-Key', randomUUID())
            .send(body);

        // The model: the whole business logic in a few lines.
        let balance = 0;
        const payments: { id: string; amount: number; refunded: number }[] = [];

        for (const op of ops) {
          if (op.kind === 'capture') {
            const pi = await paidIntent(app, m, op.amount);
            const fee = Number(platformFee(Money.of(op.amount, 'usd')).amount);
            expect(pi.fee_amount).toBe(fee);
            balance += op.amount - fee;
            payments.push({ id: pi.id, amount: op.amount, refunded: 0 });
          } else if (op.kind === 'refund') {
            if (payments.length === 0) continue;
            const p = payments[op.pick % payments.length];
            const remaining = p.amount - p.refunded;
            const amount = op.amount ?? remaining;
            const res = await post('/v1/refunds', {
              payment_intent: p.id,
              ...(op.amount ? { amount: op.amount } : {}),
            });
            if (remaining === 0) expect(res.status).toBe(409);
            else if (amount > remaining) expect(res.status).toBe(400);
            else {
              expect(res.status).toBe(201);
              p.refunded += amount;
              balance -= amount;
            }
          } else {
            const res = await post('/v1/payouts', { amount: op.amount, currency: 'usd' });
            if (op.amount <= balance) {
              expect(res.status).toBe(201);
              balance -= op.amount;
            } else {
              expect(res.status).toBe(422);
            }
          }
        }

        const got = await request(app.getHttpServer()).get('/v1/balance').set(auth).expect(200);
        expect(
          got.body.available.find((b: { currency: string }) => b.currency === 'usd')?.amount ?? 0,
        ).toBe(balance);

        const run = await app.get(ReconciliationService).run('property-test');
        expect(run.checks.filter((c) => !c.passed)).toEqual([]);
      }),
      { numRuns: 15 },
    );
  });
});
