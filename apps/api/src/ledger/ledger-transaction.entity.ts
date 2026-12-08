import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { LedgerTransactionType } from './ledger.types';

/** Append-only: rows are never updated or deleted (enforced by triggers and grants). */
@Entity('ledger_transactions')
export class LedgerTransaction {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'text' }) type!: LedgerTransactionType;
  @Column({ name: 'reference_type', type: 'text', nullable: true }) referenceType!: string | null;
  @Column({ name: 'reference_id', type: 'uuid', nullable: true }) referenceId!: string | null;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ name: 'reverses_transaction_id', type: 'uuid', nullable: true })
  reversesTransactionId!: string | null;
  @Column({ name: 'effective_at', type: 'timestamptz' }) effectiveAt!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
