import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { inTransaction } from '../common/db/transaction';
import { MetricsService } from '../metrics/metrics.service';
import { PaymentIntentsService } from '../payment-intents/payment-intents.service';
import { FakeProcessorService } from '../processor/fake-processor.service';

/** An intent may legitimately be `processing` for this long before we call it stuck. */
export const STUCK_AFTER_SECONDS = 60;

/**
 * Job "stuck-payment-recovery" (Section 9).
 *
 * Confirm commits `processing`, calls the processor, then commits the result. If the process
 * dies in between, or the processor errored, the intent stays `processing`. This job asks the
 * processor what happened to that attempt (by the reference saved in step 1) and finishes the
 * job exactly as step 3 would have:
 *  - the processor has a result  → apply it (succeeded + ledger capture, or declined);
 *  - the processor never saw it  → requires_payment_method / processing_error, safe to retry.
 * Applying uses the same locked, state-checked code as confirm, so it is safe even if the
 * original request finishes at the same moment: whichever commits second changes nothing.
 */
@Injectable()
export class RecoveryService {
  private readonly logger = new Logger(RecoveryService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly intents: PaymentIntentsService,
    private readonly processor: FakeProcessorService,
    private readonly metrics: MetricsService,
  ) {}

  async recoverStuck(limit = 50): Promise<number> {
    const stuck: { id: string; processor_reference: string | null }[] = await this.dataSource.query(
      `SELECT id, processor_reference FROM payment_intents
        WHERE status = 'processing' AND updated_at < now() - make_interval(secs => $1)
        ORDER BY updated_at LIMIT $2`,
      [STUCK_AFTER_SECONDS, limit],
    );

    let recovered = 0;
    for (const intent of stuck) {
      const result = intent.processor_reference
        ? await this.processor.getCharge(intent.processor_reference)
        : null;
      const outcome = await inTransaction(this.dataSource, (m) =>
        result
          ? this.intents.applyProcessorResult(m, intent.id, result)
          : this.intents.markUnseen(m, intent.id),
      );
      if (outcome && outcome.status !== 'processing') {
        recovered += 1;
        this.metrics.payments.inc({
          status: outcome.status === 'succeeded' ? 'succeeded' : 'failed',
        });
        this.logger.warn(
          { payment_intent: intent.id, result: result?.status ?? 'unseen', status: outcome.status },
          'Recovered a stuck payment',
        );
      }
    }
    return recovered;
  }
}
