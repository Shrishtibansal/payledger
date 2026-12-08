import { Module } from '@nestjs/common';
import { PaymentIntentsModule } from '../payment-intents/payment-intents.module';
import { ProcessorModule } from '../processor/processor.module';
import { DashboardController } from './dashboard.controller';

@Module({ imports: [PaymentIntentsModule, ProcessorModule], controllers: [DashboardController] })
export class DashboardModule {}
