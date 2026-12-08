import { Module } from '@nestjs/common';
import { ProcessorModule } from '../processor/processor.module';
import { PaymentMethodsController } from './payment-methods.controller';

@Module({ imports: [ProcessorModule], controllers: [PaymentMethodsController] })
export class PaymentMethodsModule {}
