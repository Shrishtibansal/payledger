import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintTransformer } from '../common/db/bigint.transformer';
import { unixSeconds } from '../common/pagination';

export const REFUND_REASONS = ['duplicate', 'fraudulent', 'requested_by_customer'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

@Entity('refunds')
export class Refund {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ name: 'payment_intent_id', type: 'uuid' }) paymentIntentId!: string;
  @Column({ type: 'bigint', transformer: bigintTransformer }) amount!: bigint;
  @Column({ type: 'text' }) currency!: string;
  @Column({ type: 'text', nullable: true }) reason!: RefundReason | null;
  @Column({ type: 'text' }) status!: 'succeeded';
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentRefund(r: Refund) {
  return {
    id: r.id,
    object: 'refund' as const,
    payment_intent: r.paymentIntentId,
    amount: Number(r.amount),
    currency: r.currency,
    reason: r.reason,
    status: r.status,
    created: unixSeconds(r.createdAt),
  };
}
