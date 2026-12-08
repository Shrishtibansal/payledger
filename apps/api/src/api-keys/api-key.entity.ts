import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

@Entity('api_keys')
export class ApiKey {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ type: 'text' }) name!: string;
  @Column({ type: 'text' }) prefix!: string;
  @Column({ name: 'key_hash', type: 'text', select: false }) keyHash!: string;
  @Column({ type: 'text' }) last4!: string;
  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true }) lastUsedAt!: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

/** The key as the dashboard sees it later: never the secret, only enough to recognise it. */
export function presentApiKey(k: ApiKey) {
  return {
    id: k.id,
    object: 'api_key' as const,
    name: k.name,
    redacted: `${k.prefix}…${k.last4}`,
    created: unixSeconds(k.createdAt),
    last_used: unixSeconds(k.lastUsedAt),
    revoked: unixSeconds(k.revokedAt),
  };
}
