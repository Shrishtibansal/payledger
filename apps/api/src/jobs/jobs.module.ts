import { Module, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { PayoutsModule } from '../payouts/payouts.module';
import { PayoutsService } from '../payouts/payouts.service';
import { ReconciliationService } from '../reconciliation/reconciliation.service';
import { ReliabilityModule } from '../reconciliation/reliability.module';
import { RecoveryService } from '../recovery/recovery.service';
import { MetricsService } from '../metrics/metrics.service';
import { WebhookDispatcher } from '../webhooks/webhook-dispatcher.service';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { JobScheduler } from './job-scheduler.service';

/** Registers every background job (Section 9). Started by worker.ts, or by main.ts when embedded. */
@Module({
  imports: [WebhooksModule, PayoutsModule, ReliabilityModule],
  providers: [JobScheduler],
  exports: [JobScheduler],
})
export class JobsModule implements OnModuleInit {
  constructor(
    private readonly scheduler: JobScheduler,
    private readonly webhooks: WebhookDispatcher,
    private readonly payouts: PayoutsService,
    private readonly idempotency: IdempotencyService,
    private readonly recovery: RecoveryService,
    private readonly reconciliation: ReconciliationService,
    private readonly metrics: MetricsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.webhooks.onResult((result) => this.metrics.webhookDeliveries.inc({ result }));
    const s = this.scheduler;
    s.register({
      name: 'webhook-delivery',
      intervalMs: 1_000,
      exclusive: false,
      batchSize: 20,
      run: () => this.webhooks.runOnce(20),
    });
    s.register({
      name: 'payout-settlement',
      intervalMs: 10_000,
      exclusive: true,
      run: () => this.payouts.settleDue(),
    });
    s.register({
      name: 'idempotency-cleanup',
      intervalMs: 3_600_000,
      exclusive: true,
      run: () => this.idempotency.deleteExpired(),
    });
    s.register({
      name: 'stuck-payment-recovery',
      intervalMs: 30_000,
      exclusive: true,
      run: () => this.recovery.recoverStuck(),
    });
    s.register({
      name: 'reconciliation',
      intervalMs: 24 * 3_600_000,
      exclusive: true,
      run: async () => {
        await this.reconciliation.run('schedule');
      },
    });
    s.register({
      name: 'api-log-cleanup',
      intervalMs: 3_600_000,
      exclusive: true,
      run: async () => {
        const [, count]: [unknown, number] = await this.dataSource.query(
          `DELETE FROM api_request_logs WHERE created_at < now() - interval '7 days'`,
        );
        return count;
      },
    });
  }
}
