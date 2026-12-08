import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintTransformer } from '../common/db/bigint.transformer';
import { unixSeconds } from '../common/pagination';
import type { PaymentIntentStatus } from './state-machine';

@Entity('payment_intents')
export class PaymentIntent {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ name: 'customer_id', type: 'uuid', nullable: true }) customerId!: string | null;
  @Column({ name: 'payment_method_id', type: 'uuid', nullable: true }) paymentMethodId!:
    string | null;
  @Column({ type: 'bigint', transformer: bigintTransformer }) amount!: bigint;
  @Column({ type: 'text' }) currency!: string;
  @Column({ type: 'text' }) status!: PaymentIntentStatus;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'jsonb' }) metadata!: Record<string, string>;
  @Column({ name: 'fee_amount', type: 'bigint', nullable: true, transformer: bigintTransformer })
  feeAmount!: bigint | null;
  @Column({ name: 'net_amount', type: 'bigint', nullable: true, transformer: bigintTransformer })
  netAmount!: bigint | null;
  @Column({ name: 'failure_code', type: 'text', nullable: true }) failureCode!: string | null;
  @Column({ name: 'failure_message', type: 'text', nullable: true }) failureMessage!: string | null;
  @Column({ name: 'processor_reference', type: 'text', nullable: true })
  processorReference!: string | null;
  @Column({ type: 'int' }) version!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

const num = (v: bigint | null) => (v === null ? null : Number(v));

export function presentPaymentIntent(pi: PaymentIntent) {
  return {
    id: pi.id,
    object: 'payment_intent' as const,
    amount: Number(pi.amount),
    currency: pi.currency,
    status: pi.status,
    customer: pi.customerId,
    payment_method: pi.paymentMethodId,
    description: pi.description,
    metadata: pi.metadata,
    fee_amount: num(pi.feeAmount),
    net_amount: num(pi.netAmount),
    last_payment_error: pi.failureCode
      ? { code: pi.failureCode, message: pi.failureMessage }
      : null,
    processor_reference: pi.processorReference,
    created: unixSeconds(pi.createdAt),
  };
}
