import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { MerchantRole } from '../common/auth/auth-context';
import { unixSeconds } from '../common/pagination';

@Entity('merchants')
export class Merchant {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'text' }) name!: string;
  @Column({ type: 'text' }) email!: string;
  @Column({ name: 'password_hash', type: 'text', select: false }) passwordHash!: string;
  @Column({ type: 'text' }) status!: 'active' | 'disabled';
  @Column({ type: 'text' }) role!: MerchantRole;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentMerchant(m: Merchant) {
  return {
    id: m.id,
    object: 'merchant' as const,
    name: m.name,
    email: m.email,
    role: m.role,
    created: unixSeconds(m.createdAt),
  };
}
