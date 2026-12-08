import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { actorOf, AuthContext, RequestMeta } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { MAX_AMOUNT } from '../common/money/currency';
import { Money } from '../common/money/money';
import { ListQuery, paginate, toList } from '../common/pagination';
import { EventsService } from '../events/events.service';
import { IdempotencyService, IdempotentRequest, Outcome } from '../idempotency/idempotency.service';
import { LedgerService } from '../ledger/ledger.service';
import { PaymentIntent } from '../payment-intents/payment-intent.entity';
import { presentRefund, Refund, RefundReason } from './refund.entity';

export type PresentedRefund = ReturnType<typeof presentRefund>;

@Injectable()
export class RefundsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Refund all or part of a succeeded payment (Section 5.5).
   *
   * The payment intent row is locked FOR UPDATE first. Every refund of the same payment takes
   * the same lock, so they run one at a time: each one sees the refunds committed before it
   * and the total can never exceed the captured amount, however many arrive in parallel.
   */
  async create(
    auth: AuthContext,
    input: { payment_intent: string; amount?: number; reason?: RefundReason },
    idem: IdempotentRequest,
    meta: RequestMeta,
  ): Promise<Outcome<PresentedRefund>> {
    if (input.amount !== undefined && BigInt(input.amount) > MAX_AMOUNT) {
      throw ApiError.invalid('amount_too_large', `Amount must be at most ${MAX_AMOUNT}.`, 'amount');
    }
    return this.idempotency.run(idem, 201, async (m) => {
      const intent = await m
        .getRepository(PaymentIntent)
        .createQueryBuilder('pi')
        .setLock('pessimistic_write')
        .where('pi.id = :id AND pi.merchant_id = :merchantId', {
          id: input.payment_intent,
          merchantId: auth.merchantId,
        })
        .getOne();
      if (!intent) {
        throw ApiError.invalid(
          'resource_missing',
          `No such payment_intent: '${input.payment_intent}'`,
          'payment_intent',
        );
      }
      if (intent.status !== 'succeeded') {
        throw ApiError.conflict(
          'payment_intent_not_refundable',
          `Only succeeded payments can be refunded; this one is ${intent.status}.`,
        );
      }

      const [{ refunded }]: { refunded: string }[] = await m.query(
        `SELECT COALESCE(sum(amount), 0)::text AS refunded FROM refunds WHERE payment_intent_id = $1`,
        [intent.id],
      );
      const remaining = intent.amount - BigInt(refunded);
      if (remaining === 0n) {
        throw ApiError.conflict(
          'charge_already_refunded',
          'This payment has already been fully refunded.',
        );
      }
      const amount = input.amount === undefined ? remaining : BigInt(input.amount);
      if (amount > remaining) {
        throw ApiError.invalid(
          'amount_too_large',
          `Refund amount (${amount}) is greater than the amount left to refund (${remaining}).`,
          'amount',
        );
      }

      const repo = m.getRepository(Refund);
      const refund = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          paymentIntentId: intent.id,
          amount,
          currency: intent.currency,
          reason: input.reason ?? null,
          status: 'succeeded',
        }),
      );
      // The merchant bears the whole refund (fees are not returned); the balance may go negative.
      await this.ledger.postRefund(m, {
        merchantId: auth.merchantId,
        amount: Money.of(amount, intent.currency),
        refundId: refund.id,
      });
      const presented = presentRefund(refund);
      await this.events.emit(m, auth.merchantId, 'refund.created', presented);
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'refund.created',
          entityType: 'refund',
          entityId: refund.id,
          meta,
        },
        m,
      );
      return presented;
    });
  }

  async get(auth: AuthContext, id: string): Promise<PresentedRefund> {
    const refund = await this.dataSource
      .getRepository(Refund)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!refund) throw ApiError.notFound('refund', id);
    return presentRefund(refund);
  }

  async list(auth: AuthContext, query: ListQuery & { payment_intent?: string }) {
    const qb = this.dataSource
      .getRepository(Refund)
      .createQueryBuilder('r')
      .where('r.merchant_id = :merchantId', { merchantId: auth.merchantId });
    if (query.payment_intent) {
      qb.andWhere('r.payment_intent_id = :pi', { pi: query.payment_intent });
    }
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(rows.map(presentRefund), hasMore);
  }
}
