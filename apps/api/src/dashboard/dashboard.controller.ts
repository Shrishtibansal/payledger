import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsDefined, IsIn } from 'class-validator';
import { DataSource } from 'typeorm';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { Auth, AuthContext } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { IdParam } from '../common/id-param.pipe';
import { presentPaymentIntent, PaymentIntent } from '../payment-intents/payment-intent.entity';
import { noIdempotency, PaymentIntentsService } from '../payment-intents/payment-intents.service';
import { PaymentMethod } from '../payment-methods/payment-method.entity';
import { TEST_CARDS } from '../processor/cards';
import { FakeProcessorService } from '../processor/fake-processor.service';
import { presentRefund, Refund } from '../refunds/refund.entity';

class TestPaymentDto {
  @ApiProperty({ example: 2500 })
  @IsDefined()
  amount!: unknown;

  @ApiProperty({ example: 'usd' })
  @IsDefined()
  currency!: unknown;

  @ApiProperty({ example: '4242424242424242', enum: Object.keys(TEST_CARDS) })
  @IsIn(Object.keys(TEST_CARDS))
  card!: string;
}

/**
 * Endpoints only the dashboard needs. Everything else the dashboard shows comes from the public
 * /v1 API (which accepts the dashboard session), so there is one implementation of each resource.
 */
@ApiTags('Dashboard')
@ApiBearerAuth('dashboard')
@UseGuards(DashboardAuthGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly intents: PaymentIntentsService,
    private readonly processor: FakeProcessorService,
  ) {}

  /** Overview: 30-day volume per day, success rate and totals. */
  @Get('overview')
  async overview(@Auth() auth: AuthContext) {
    const merchantId = auth.merchantId;
    const volume: { day: string; currency: string; amount: string; count: string }[] =
      await this.dataSource.query(
        `SELECT to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
              e.payload->'data'->'object'->>'currency' AS currency,
              sum((e.payload->'data'->'object'->>'amount')::bigint)::text AS amount, count(*)::text AS count
         FROM events e
        WHERE e.merchant_id = $1 AND e.type = 'payment_intent.succeeded' AND e.created_at > now() - interval '30 days'
        GROUP BY 1, 2 ORDER BY 1`,
        [merchantId],
      );
    const [outcomes]: { succeeded: string; failed: string }[] = await this.dataSource.query(
      `SELECT count(*) FILTER (WHERE type = 'payment_intent.succeeded')::text AS succeeded,
              count(*) FILTER (WHERE type = 'payment_intent.payment_failed')::text AS failed
         FROM events WHERE merchant_id = $1 AND created_at > now() - interval '30 days'`,
      [merchantId],
    );
    const totals: { currency: string; gross: string; refunded: string; payments: string }[] =
      await this.dataSource.query(
        `SELECT pi.currency, sum(pi.amount)::text AS gross, count(*)::text AS payments,
              COALESCE((SELECT sum(r.amount) FROM refunds r WHERE r.merchant_id = $1 AND r.currency = pi.currency), 0)::text AS refunded
         FROM payment_intents pi WHERE pi.merchant_id = $1 AND pi.status = 'succeeded'
        GROUP BY pi.currency ORDER BY pi.currency`,
        [merchantId],
      );
    const [{ customers }]: { customers: string }[] = await this.dataSource.query(
      `SELECT count(*)::text AS customers FROM customers WHERE merchant_id = $1`,
      [merchantId],
    );
    const balances: { currency: string; balance: string }[] = await this.dataSource.query(
      `SELECT currency, balance::text FROM ledger_accounts WHERE merchant_id = $1 AND code = 'merchant_payable' ORDER BY currency`,
      [merchantId],
    );
    const succeeded = Number(outcomes.succeeded);
    const attempts = succeeded + Number(outcomes.failed);
    return {
      volume: volume.map((v) => ({
        day: v.day,
        currency: v.currency,
        amount: Number(v.amount),
        count: Number(v.count),
      })),
      success_rate: attempts === 0 ? null : succeeded / attempts,
      attempts,
      totals: totals.map((t) => ({
        currency: t.currency,
        gross: Number(t.gross),
        refunded: Number(t.refunded),
        payments: Number(t.payments),
      })),
      customers: Number(customers),
      available: balances.map((b) => ({ currency: b.currency, amount: Number(b.balance) })),
    };
  }

  /** Payment detail: the payment, its refunds, its event timeline and its ledger entries. */
  @Get('payments/:id')
  async payment(@Auth() auth: AuthContext, @Param('id', new IdParam('payment_intent')) id: string) {
    const intent = await this.dataSource
      .getRepository(PaymentIntent)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!intent) throw ApiError.notFound('payment_intent', id);
    const refunds = await this.dataSource
      .getRepository(Refund)
      .find({
        where: { paymentIntentId: id, merchantId: auth.merchantId },
        order: { createdAt: 'ASC' },
      });
    const events: { payload: unknown }[] = await this.dataSource.query(
      `SELECT payload FROM events
        WHERE merchant_id = $1
          AND (payload->'data'->'object'->>'id' = $2 OR payload->'data'->'object'->>'payment_intent' = $2)
        ORDER BY created_at, id`,
      [auth.merchantId, id],
    );
    const ledger: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT t.id AS transaction_id, t.type, t.created_at, e.id::text AS entry_id, a.code AS account,
              e.direction, e.amount::int AS amount, e.currency
         FROM ledger_transactions t
         JOIN ledger_entries e ON e.transaction_id = t.id
         JOIN ledger_accounts a ON a.id = e.account_id
        WHERE t.reference_id = ANY($1::uuid[])
        ORDER BY e.id`,
      [[id, ...refunds.map((r) => r.id)]],
    );
    const pm = intent.paymentMethodId
      ? await this.dataSource.getRepository(PaymentMethod).findOneBy({ id: intent.paymentMethodId })
      : null;
    return {
      payment: presentPaymentIntent(intent),
      card: pm ? { brand: pm.brand, last4: pm.last4 } : null,
      refunds: refunds.map(presentRefund),
      amount_refunded: refunds.reduce((sum, r) => sum + Number(r.amount), 0),
      events: events.map((e) => e.payload),
      ledger,
    };
  }

  /**
   * "Create test payment" (Section 12): card + intent + confirm in one click, so a demo needs no
   * curl. TEST MODE only, and only with the documented test card numbers.
   */
  @Post('test-payment')
  async testPayment(@Auth() auth: AuthContext, @Body() body: TestPaymentDto) {
    const { token, brand, last4 } = await this.processor.tokenize({ number: body.card });
    const repo = this.dataSource.getRepository(PaymentMethod);
    const pm = await repo.save(
      repo.create({
        merchantId: auth.merchantId,
        customerId: null,
        token,
        brand,
        last4,
        expMonth: 12,
        expYear: 2034,
      }),
    );
    const idem = noIdempotency(auth);
    const created = await this.intents.create(
      auth,
      {
        amount: body.amount,
        currency: body.currency,
        payment_method: pm.id,
        description: 'Dashboard test payment',
      },
      idem,
    );
    const confirmed = await this.intents.confirm(auth, created.body.id, {}, idem);
    return confirmed.body;
  }
}
