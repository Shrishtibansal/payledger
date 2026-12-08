import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { actorOf, AuthContext, RequestMeta } from '../common/auth/auth-context';
import { inTransaction } from '../common/db/transaction';
import { ApiError } from '../common/errors/api-error';
import { checkAmount } from '../common/money/money';
import { ListQuery, paginate, toList } from '../common/pagination';
import { APP_CONFIG, AppConfig } from '../config/env';
import { EventsService } from '../events/events.service';
import { IdempotencyService, IdempotentRequest, Outcome } from '../idempotency/idempotency.service';
import { LedgerService } from '../ledger/ledger.service';
import { Payout, presentPayout } from './payout.entity';

export type PresentedPayout = ReturnType<typeof presentPayout>;

@Injectable()
export class PayoutsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly ledger: LedgerService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Pays out part of the merchant's balance (Section 5.5).
   *
   * Check-then-act on a balance is only safe under a lock: we lock the merchant_payable row (and
   * platform_cash, in id order like every other posting) BEFORE reading the balance. A second
   * payout for the same merchant waits, then sees the reduced balance. 50 parallel payouts can
   * never take the balance below zero.
   */
  async create(
    auth: AuthContext,
    input: { amount: unknown; currency: unknown },
    idem: IdempotentRequest,
    meta: RequestMeta,
  ): Promise<Outcome<PresentedPayout>> {
    const check = checkAmount(input.amount, input.currency, { minimum: 1n });
    if (!check.ok) {
      throw ApiError.invalid(
        check.code,
        check.message,
        check.code === 'currency_unsupported' ? 'currency' : 'amount',
      );
    }
    const money = check.money;

    return this.idempotency.run(idem, 201, async (m) => {
      const payable = await this.ledger.merchantPayable(m, auth.merchantId, money.currency);
      const cash = await this.ledger.platformCash(m, money.currency);
      const locked = await this.ledger.lockAccounts(m, [payable.id, cash.id]);
      const available = locked.find((a) => a.id === payable.id)!.balance;
      if (available < money.amount) {
        throw ApiError.unprocessable(
          'insufficient_balance',
          `Available balance is ${available} ${money.currency}; cannot pay out ${money.amount}.`,
          'amount',
        );
      }

      const repo = m.getRepository(Payout);
      const payout = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          amount: money.amount,
          currency: money.currency,
          status: 'pending',
          arrivalDate: new Date(Date.now() + this.config.payoutDelaySeconds * 1000),
          paidAt: null,
        }),
      );
      await this.ledger.postPayout(m, {
        merchantId: auth.merchantId,
        amount: money,
        payoutId: payout.id,
      });
      const presented = presentPayout(payout);
      await this.events.emit(m, auth.merchantId, 'payout.created', presented);
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'payout.created',
          entityType: 'payout',
          entityId: payout.id,
          meta,
        },
        m,
      );
      return presented;
    });
  }

  async get(auth: AuthContext, id: string): Promise<PresentedPayout> {
    const payout = await this.dataSource
      .getRepository(Payout)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!payout) throw ApiError.notFound('payout', id);
    return presentPayout(payout);
  }

  async list(auth: AuthContext, query: ListQuery) {
    const qb = this.dataSource
      .getRepository(Payout)
      .createQueryBuilder('p')
      .where('p.merchant_id = :merchantId', { merchantId: auth.merchantId });
    const { rows, hasMore } = await paginate(qb, query, auth);
    return toList(rows.map(presentPayout), hasMore);
  }

  /**
   * Job "payout-settlement": the simulated bank transfer arrives. Marks due payouts paid and
   * emits payout.paid, in one transaction per batch. SKIP LOCKED lets several workers share
   * the work without both settling the same payout.
   */
  async settleDue(limit = 100): Promise<number> {
    return inTransaction(this.dataSource, async (m) => {
      // For UPDATE ... RETURNING, TypeORM's query() returns [rows, affectedCount].
      const [rows]: [{ id: string }[], number] = await m.query(
        `UPDATE payouts SET status = 'paid', paid_at = now()
          WHERE id IN (SELECT id FROM payouts WHERE status = 'pending' AND arrival_date <= now()
                       ORDER BY arrival_date LIMIT $1 FOR UPDATE SKIP LOCKED)
          RETURNING id`,
        [limit],
      );
      for (const { id } of rows) {
        const payout = await m.getRepository(Payout).findOneByOrFail({ id });
        await this.events.emit(m, payout.merchantId, 'payout.paid', presentPayout(payout));
      }
      return rows.length;
    });
  }
}
