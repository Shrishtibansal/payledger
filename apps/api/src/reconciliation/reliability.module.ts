import { Module } from '@nestjs/common';
import { AdminController } from '../admin/admin.controller';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentIntentsModule } from '../payment-intents/payment-intents.module';
import { ProcessorModule } from '../processor/processor.module';
import { RecoveryService } from '../recovery/recovery.service';
import { ReconciliationService } from './reconciliation.service';

/** Stuck-payment recovery, reconciliation and the admin endpoints (Phase 7). */
@Module({
  imports: [LedgerModule, PaymentIntentsModule, ProcessorModule],
  controllers: [AdminController],
  providers: [ReconciliationService, RecoveryService],
  exports: [ReconciliationService, RecoveryService],
})
export class ReliabilityModule {}
