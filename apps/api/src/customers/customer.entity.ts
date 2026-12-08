import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

@Entity('customers')
export class Customer {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ type: 'text', nullable: true }) email!: string | null;
  @Column({ type: 'text', nullable: true }) name!: string | null;
  @Column({ type: 'jsonb' }) metadata!: Record<string, string>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentCustomer(c: Customer) {
  return {
    id: c.id,
    object: 'customer' as const,
    email: c.email,
    name: c.name,
    metadata: c.metadata,
    created: unixSeconds(c.createdAt),
  };
}
