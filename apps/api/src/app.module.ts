import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule } from './config/config.module';
import { APP_CONFIG, AppConfig } from './config/env';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { LedgerModule } from './ledger/ledger.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CustomersModule } from './customers/customers.module';
import { EventsModule } from './events/events.module';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { PaymentIntentsModule } from './payment-intents/payment-intents.module';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module';
import { RefundsModule } from './refunds/refunds.module';
import { PayoutsModule } from './payouts/payouts.module';
import { BalanceModule } from './balance/balance.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { JobsModule } from './jobs/jobs.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { MetricsModule } from './metrics/metrics.module';
import { ReliabilityModule } from './reconciliation/reliability.module';
import { assignRequestId } from './common/request-id';
import { LOG_REDACT_PATHS } from './common/logging';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        pinoHttp: {
          level: config.nodeEnv === 'test' ? 'silent' : config.logLevel,
          genReqId: assignRequestId,
          // Card numbers, CVCs, passwords and keys must never reach a log line.
          redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
          customProps: (req) => ({ request_id: (req as { id?: string }).id }),
          transport:
            config.nodeEnv === 'development'
              ? { target: 'pino-pretty', options: { singleLine: true } }
              : undefined,
        },
      }),
    }),
    DatabaseModule,
    HealthModule,
    MetricsModule,
    LedgerModule,
    AuditModule,
    AuthModule,
    EventsModule,
    IdempotencyModule,
    CustomersModule,
    PaymentMethodsModule,
    PaymentIntentsModule,
    RefundsModule,
    PayoutsModule,
    BalanceModule,
    WebhooksModule,
    ReliabilityModule,
    DashboardModule,
    JobsModule,
  ],
})
export class AppModule {}
