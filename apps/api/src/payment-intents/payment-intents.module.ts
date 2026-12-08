import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { ProcessorModule } from '../processor/processor.module';
import { PaymentIntentsController } from './payment-intents.controller';
import { PaymentIntentsService } from './payment-intents.service';

@Module({
  imports: [LedgerModule, ProcessorModule],
  controllers: [PaymentIntentsController],
  providers: [PaymentIntentsService],
  exports: [PaymentIntentsService],
})
export class PaymentIntentsModule {}
