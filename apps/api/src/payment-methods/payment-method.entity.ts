import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

/** Never the card number or CVC: only what is safe to show (brand, last 4, expiry). */
@Entity('payment_methods')
export class PaymentMethod {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ name: 'customer_id', type: 'uuid', nullable: true }) customerId!: string | null;
  @Column({ type: 'text' }) token!: string;
  @Column({ type: 'text' }) brand!: string;
  @Column({ type: 'text' }) last4!: string;
  @Column({ name: 'exp_month', type: 'int' }) expMonth!: number;
  @Column({ name: 'exp_year', type: 'int' }) expYear!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentPaymentMethod(pm: PaymentMethod) {
  return {
    id: pm.id,
    object: 'payment_method' as const,
    token: pm.token,
    customer: pm.customerId,
    card: { brand: pm.brand, last4: pm.last4, exp_month: pm.expMonth, exp_year: pm.expYear },
    created: unixSeconds(pm.createdAt),
  };
}
