import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

export type DeliveryStatus = 'pending' | 'succeeded' | 'failed' | 'dead';

@Entity('webhook_deliveries')
export class WebhookDelivery {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ name: 'event_id', type: 'uuid' }) eventId!: string;
  @Column({ name: 'endpoint_id', type: 'uuid' }) endpointId!: string;
  @Column({ type: 'text' }) status!: DeliveryStatus;
  @Column({ name: 'attempt_count', type: 'int' }) attemptCount!: number;
  @Column({ name: 'next_attempt_at', type: 'timestamptz', nullable: true })
  nextAttemptAt!: Date | null;
  @Column({ name: 'last_attempt_at', type: 'timestamptz', nullable: true })
  lastAttemptAt!: Date | null;
  @Column({ name: 'last_response_status', type: 'int', nullable: true }) lastResponseStatus!:
    number | null;
  @Column({ name: 'last_response_body', type: 'text', nullable: true }) lastResponseBody!:
    string | null;
  @Column({ name: 'last_error', type: 'text', nullable: true }) lastError!: string | null;
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true }) lockedUntil!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentDelivery(d: WebhookDelivery & { eventType?: string }) {
  return {
    id: d.id,
    object: 'webhook_delivery' as const,
    event: d.eventId,
    event_type: d.eventType ?? null,
    endpoint: d.endpointId,
    status: d.status,
    attempt_count: d.attemptCount,
    next_attempt:
      d.status === 'pending' || d.status === 'failed' ? unixSeconds(d.nextAttemptAt) : null,
    last_attempt: unixSeconds(d.lastAttemptAt),
    last_response_status: d.lastResponseStatus,
    last_response_body: d.lastResponseBody,
    last_error: d.lastError,
    created: unixSeconds(d.createdAt),
  };
}
