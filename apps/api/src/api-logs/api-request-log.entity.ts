import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { unixSeconds } from '../common/pagination';

@Entity('api_request_logs')
export class ApiRequestLog {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'merchant_id', type: 'uuid' }) merchantId!: string;
  @Column({ name: 'request_id', type: 'text' }) requestId!: string;
  @Column({ type: 'text' }) method!: string;
  @Column({ type: 'text' }) path!: string;
  @Column({ type: 'int' }) status!: number;
  @Column({ name: 'duration_ms', type: 'int' }) durationMs!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

export function presentApiRequestLog(l: ApiRequestLog) {
  return {
    id: l.id,
    object: 'api_request_log' as const,
    request_id: l.requestId,
    method: l.method,
    path: l.path,
    status: l.status,
    duration_ms: l.durationMs,
    created: unixSeconds(l.createdAt),
  };
}
