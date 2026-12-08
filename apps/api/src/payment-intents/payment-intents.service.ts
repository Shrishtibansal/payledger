import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthContext } from '../common/auth/auth-context';
import { inTransaction } from '../common/db/transaction';
import { ApiError } from '../common/errors/api-error';
import { checkAmount, Money, platformFee } from '../common/money/money';
import { ListQuery, paginate, toList } from '../common/pagination';
import { Customer } from '../customers/customer.entity';
import { EventsService } from '../events/events.service';
import { LedgerService } from '../ledger/ledger.service';
import { MetricsService } from '../metrics/metrics.service';
import { PaymentMethod } from '../payment-methods/payment-method.entity';
import { IdempotencyService, IdempotentRequest, Outcome } from '../idempotency/idempotency.service';
import { ChargeResult, FakeProcessorService } from '../processor/fake-processor.service';
import { PaymentIntent, presentPaymentIntent } from './payment-intent.entity';
import { CreatePaymentIntentDto, ListPaymentIntentsQuery } from './payment-intents.dto';
import { PaymentIntentAction, transition } from './state-machine';

export type PresentedPaymentIntent = ReturnType<typeof presentPaymentIntent>;

/** An idempotent replay found in step 1: stop and answer with the stored response. */
class ReplayFound {
  constructor(
    readonly status: number,
    readonly body: PresentedPaymentIntent,
  ) {}
}

/** For internal callers (dashboard demo, tests) that do not use an Idempotency-Key. */
export function noIdempotency(auth: AuthContext, requestId = 'internal'): IdempotentRequest {
  return { merchantId: auth.merchantId, key: undefined, method: '', path: '', body: {}, requestId };
}

@Injectable()
export class PaymentIntentsService {
  private readonly logger = new Logger(PaymentIntentsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly ledger: LedgerService,
    private readonly events: EventsService,
    private readonly processor: FakeProcessorService,
    private readonly idempotency: IdempotencyService,
    private readonly metrics: MetricsService,
  ) {}

  async create(
    auth: AuthContext,
    dto: CreatePaymentIntentDto,
    idem: IdempotentRequest,
  ): Promise<Outcome<PresentedPaymentIntent>> {
    const check = checkAmount(dto.amount, dto.currency);
    if (!check.ok) {
      const param = check.code === 'currency_unsupported' ? 'currency' : 'amount';
      throw ApiError.invalid(check.code, check.message, param);
    }
    // Validation errors are thrown before the idempotency key is claimed: they are never stored.
    return this.idempotency.run(idem, 201, async (m) => {
      if (dto.customer) await this.requireCustomer(m, auth.merchantId, dto.customer);
      const pm = dto.payment_method
        ? await this.requirePaymentMethod(m, auth.merchantId, dto.payment_method, dto.customer)
        : null;
      const repo = m.getRepository(PaymentIntent);
      const intent = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          customerId: dto.customer ?? null,
          paymentMethodId: pm?.id ?? null,
          amount: check.money.amount,
          currency: check.money.currency,
          status: pm ? 'requires_confirmation' : 'requires_payment_method',
          description: dto.description ?? null,
          metadata: dto.metadata ?? {},
          version: 1,
          updatedAt: new Date(),
        }),
      );
      return presentPaymentIntent(intent);
    });
  }

  async get(auth: AuthContext, id: string): Promise<PresentedPaymentIntent> {
    const intent = await this.dataSource
      .getRepository(PaymentIntent)
      .findOneBy({ id, merchantId: auth.merchantId });
    if (!intent) throw ApiError.notFound('payment_intent', id);
    return presentPaymentIntent(intent);
  }

  async list(auth: AuthContext, query: ListPaymentIntentsQuery) {
    const qb = this.dataSource
      .getRepository(PaymentIntent)
      .createQueryBuilder('pi')
      .where('pi.merchant_id = :merchantId', { merchantId: auth.merchantId });
    if (query.status) qb.andWhere('pi.status = :status', { status: query.status });
    if (query.customer) qb.andWhere('pi.customer_id = :customer', { customer: query.customer });
    if (query['created[gte]'] !== undefined) {
      qb.andWhere('pi.created_at >= to_timestamp(:gte)', { gte: query['created[gte]'] });
    }
    if (query['created[lte]'] !== undefined) {
      // lte on whole seconds: include everything up to the end of that second.
      qb.andWhere("pi.created_at < to_timestamp(:lte) + interval '1 second'", {
        lte: query['created[lte]'],
      });
    }
    const { rows, hasMore } = await paginate(qb, query as ListQuery, auth);
    return toList(rows.map(presentPaymentIntent), hasMore);
  }

  async cancel(
    auth: AuthContext,
    id: string,
    idem: IdempotentRequest,
  ): Promise<Outcome<PresentedPaymentIntent>> {
    return this.idempotency.run(idem, 200, async (m) => {
      const intent = await this.lock(m, id, auth.merchantId);
      await this.apply(m, intent, 'cancel', {});
      const presented = presentPaymentIntent(intent);
      await this.events.emit(m, intent.merchantId, 'payment_intent.canceled', presented);
      return presented;
    });
  }

  /**
   * Confirm in three steps (Section 5.5), because the processor call must not happen while we
   * hold a database transaction (and its row locks) open:
   *
   *  1. Transaction: lock the intent, check the state machine allows it, set `processing`.
   *     A second concurrent confirm now gets a 409 instead of charging again.
   *  2. Call the processor with this attempt's reference (idempotent on its side).
   *  3. Transaction: lock the intent again, check it is STILL processing (recovery may have
   *     finished it meanwhile), apply the result and post the ledger entries together.
   *
   * If we crash between 1 and 3 the intent stays `processing`; the recovery job (Phase 7) asks
   * the processor what happened and finishes step 3 for us.
   */
  async confirm(
    auth: AuthContext,
    id: string,
    body: { payment_method?: string },
    idem: IdempotentRequest,
  ): Promise<Outcome<PresentedPaymentIntent>> {
    // ---- Step 1 (the idempotency key is claimed in this transaction)
    let keyId: string | null = null;
    let started: { intent: PaymentIntent; token: string };
    try {
      started = await inTransaction(this.dataSource, async (m) => {
        if (idem.key) {
          const claim = await this.idempotency.claim(m, idem);
          if (claim.kind === 'replay') {
            throw new ReplayFound(claim.status, claim.body as PresentedPaymentIntent);
          }
          keyId = claim.id;
        }
        const intent = await this.lock(m, id, auth.merchantId);
        if (body.payment_method) {
          const pm = await this.requirePaymentMethod(
            m,
            auth.merchantId,
            body.payment_method,
            intent.customerId ?? undefined,
          );
          await this.apply(m, intent, 'attach_payment_method', { paymentMethodId: pm.id });
        }
        // A new reference for every attempt, saved BEFORE calling the processor: retries of this
        // attempt (or crash recovery) reuse it and can never charge twice, while a new attempt
        // after a decline gets a fresh one.
        await this.apply(m, intent, 'confirm', {
          failureCode: null,
          failureMessage: null,
          processorReference: `att_${randomBytes(12).toString('hex')}`,
        });
        const pm = await m
          .getRepository(PaymentMethod)
          .findOneByOrFail({ id: intent.paymentMethodId! });
        return { intent, token: pm.token };
      });
    } catch (err) {
      if (err instanceof ReplayFound) return { status: err.status, body: err.body, replayed: true };
      // Step 1 rolled back, claim included: record a business-rule error under the key.
      await this.idempotency.storeBusinessError(idem, err);
      throw err;
    }

    // ---- Step 2 (no transaction open)
    let result: ChargeResult | null;
    try {
      result = await this.processor.charge({
        reference: started.intent.processorReference!,
        token: started.token,
        amount: started.intent.amount,
        currency: started.intent.currency,
      });
    } catch (err) {
      // Unknown outcome. Leave the intent in `processing` for the recovery job; never guess.
      this.logger.warn({ err, payment_intent: id }, 'Processor call failed; left in processing');
      result = null;
    }

    // ---- Step 3 (the key's stored response commits with the result)
    try {
      const body = await inTransaction(this.dataSource, async (m) => {
        const presented = result
          ? await this.applyProcessorResult(m, id, result)
          : presentPaymentIntent(await this.lock(m, id, auth.merchantId));
        if (keyId) await this.idempotency.complete(m, keyId, 200, presented);
        return presented;
      });
      // Counted after COMMIT, so a rolled-back result is never counted.
      this.metrics.payments.inc({
        status: body.status === 'requires_payment_method' ? 'failed' : body.status,
      });
      return { status: 200, body, replayed: false };
    } catch (err) {
      // Unexpected failure after step 1 committed: free the key so the client can retry
      // (the intent stays processing; recovery finishes it).
      await this.idempotency.release(idem);
      throw err;
    }
  }

  /**
   * Step 3, shared with crash recovery. Must run inside a transaction. If the intent is no
   * longer `processing` (someone else already applied the result), it changes nothing.
   */
  async applyProcessorResult(
    m: EntityManager,
    intentId: string,
    result: ChargeResult,
  ): Promise<PresentedPaymentIntent> {
    const intent = await this.lock(m, intentId);
    if (intent.status !== 'processing') return presentPaymentIntent(intent);

    if (result.status === 'approved') {
      const amount = Money.of(intent.amount, intent.currency);
      const fee = platformFee(amount);
      const net = amount.subtract(fee);
      await this.apply(m, intent, 'processor_approved', {
        feeAmount: fee.amount,
        netAmount: net.amount,
      });
      // Lock order (Section 5.5): the intent row is already locked; the ledger now locks the
      // accounts in id order. Same transaction: the status and the money commit together.
      await this.ledger.postCapture(m, {
        merchantId: intent.merchantId,
        amount,
        fee,
        paymentIntentId: intent.id,
      });
      const presented = presentPaymentIntent(intent);
      await this.events.emit(m, intent.merchantId, 'payment_intent.succeeded', presented);
      return presented;
    }

    await this.apply(m, intent, 'processor_declined', {
      failureCode: result.declineCode,
      failureMessage: result.message,
      paymentMethodId: null, // the client must supply a new card (or the same one again)
    });
    const presented = presentPaymentIntent(intent);
    await this.events.emit(m, intent.merchantId, 'payment_intent.payment_failed', presented);
    return presented;
  }

  /** Recovery: the processor never saw the charge, so it is safe to let the client retry. */
  async markUnseen(m: EntityManager, intentId: string): Promise<PresentedPaymentIntent | null> {
    const intent = await this.lock(m, intentId);
    if (intent.status !== 'processing') return null;
    await this.apply(m, intent, 'recover_unseen', {
      failureCode: 'processing_error',
      failureMessage: 'An error occurred while processing your card. Try again.',
    });
    const presented = presentPaymentIntent(intent);
    await this.events.emit(m, intent.merchantId, 'payment_intent.payment_failed', presented);
    return presented;
  }

  // ---- helpers ----------------------------------------------------------------------------

  /** SELECT ... FOR UPDATE, scoped to the merchant when one is given (always, for clients). */
  private async lock(m: EntityManager, id: string, merchantId?: string): Promise<PaymentIntent> {
    const intent = await m
      .getRepository(PaymentIntent)
      .createQueryBuilder('pi')
      .setLock('pessimistic_write')
      .where('pi.id = :id', { id })
      .andWhere(merchantId ? 'pi.merchant_id = :merchantId' : 'TRUE', { merchantId })
      .getOne();
    if (!intent) throw ApiError.notFound('payment_intent', id);
    return intent;
  }

  /**
   * Applies a state-machine action and saves it. The row is already locked; the version check
   * is a second, independent safety net (optimistic locking): if anything changed the row since
   * we read it, the update matches no row and we refuse instead of overwriting.
   */
  private async apply(
    m: EntityManager,
    intent: PaymentIntent,
    action: PaymentIntentAction,
    changes: Partial<
      Pick<
        PaymentIntent,
        | 'paymentMethodId'
        | 'feeAmount'
        | 'netAmount'
        | 'failureCode'
        | 'failureMessage'
        | 'processorReference'
      >
    >,
  ): Promise<void> {
    const status = transition(intent.status, action);
    const result = await m
      .createQueryBuilder()
      .update(PaymentIntent)
      .set({ ...changes, status, version: () => 'version + 1', updatedAt: () => 'now()' })
      .where('id = :id AND version = :version', { id: intent.id, version: intent.version })
      .execute();
    if (result.affected !== 1) {
      throw ApiError.conflict(
        'concurrent_update',
        'The payment intent changed meanwhile. Retry the request.',
      );
    }
    Object.assign(intent, changes, { status, version: intent.version + 1 });
  }

  private async requireCustomer(m: EntityManager, merchantId: string, id: string): Promise<void> {
    const exists = await m.getRepository(Customer).existsBy({ id, merchantId });
    if (!exists)
      throw ApiError.invalid('resource_missing', `No such customer: '${id}'`, 'customer');
  }

  private async requirePaymentMethod(
    m: EntityManager,
    merchantId: string,
    id: string,
    customerId?: string,
  ): Promise<PaymentMethod> {
    const pm = await m.getRepository(PaymentMethod).findOneBy({ id, merchantId });
    if (!pm) {
      throw ApiError.invalid(
        'resource_missing',
        `No such payment_method: '${id}'`,
        'payment_method',
      );
    }
    if (pm.customerId && customerId && pm.customerId !== customerId) {
      throw ApiError.invalid(
        'payment_method_customer_mismatch',
        'This payment method belongs to a different customer.',
        'payment_method',
      );
    }
    return pm;
  }
}
