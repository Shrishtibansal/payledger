import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintTransformer } from '../common/db/bigint.transformer';
import type { AccountType } from './ledger.types';

@Entity('ledger_accounts')
export class LedgerAccount {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid', nullable: true }) merchantId!: string | null;
  @Column({ type: 'text' }) code!: string;
  @Column({ type: 'text' }) type!: AccountType;
  @Column({ type: 'text' }) currency!: string;
  @Column({ type: 'bigint', transformer: bigintTransformer }) balance!: bigint;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
