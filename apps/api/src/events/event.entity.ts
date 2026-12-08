import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const EVENT_TYPES = [
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
  'refund.created',
  'payout.created',
  'payout.paid',
  'customer.created',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

@Entity('events')
export class EventRow {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ type: 'text' }) type!: EventType;
  @Column({ type: 'jsonb' }) payload!: EventPayload;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

/** What clients (and webhook receivers) see. `id` + `created` let receivers de-duplicate. */
export interface EventPayload {
  id: string;
  object: 'event';
  type: EventType;
  created: number;
  data: { object: Record<string, unknown> };
}
