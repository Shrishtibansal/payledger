import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

@Entity('webhook_endpoints')
export class WebhookEndpoint {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ type: 'text' }) url!: string;
  @Column({ type: 'text', select: false }) secret!: string;
  @Column({ name: 'enabled_events', type: 'text', array: true }) enabledEvents!: string[];
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ type: 'text' }) status!: 'enabled' | 'disabled';
  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true }) deletedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

export function presentEndpoint(e: WebhookEndpoint) {
  return {
    id: e.id,
    object: 'webhook_endpoint' as const,
    url: e.url,
    enabled_events: e.enabledEvents,
    description: e.description,
    status: e.status,
    created: unixSeconds(e.createdAt),
  };
}
