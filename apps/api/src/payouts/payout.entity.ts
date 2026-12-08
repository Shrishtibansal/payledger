import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintTransformer } from '../common/db/bigint.transformer';
import { unixSeconds } from '../common/pagination';

@Entity('payouts')
export class Payout {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ type: 'bigint', transformer: bigintTransformer }) amount!: bigint;
  @Column({ type: 'text' }) currency!: string;
  @Column({ type: 'text' }) status!: 'pending' | 'paid';
  @Column({ name: 'arrival_date', type: 'timestamptz' }) arrivalDate!: Date;
  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true }) paidAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentPayout(p: Payout) {
  return {
    id: p.id,
    object: 'payout' as const,
    amount: Number(p.amount),
    currency: p.currency,
    status: p.status,
    arrival_date: unixSeconds(p.arrivalDate),
    paid_at: unixSeconds(p.paidAt),
    created: unixSeconds(p.createdAt),
  };
}
