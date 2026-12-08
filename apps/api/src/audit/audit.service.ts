import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import type { RequestMeta } from '../common/auth/auth-context';

export type AuditAction =
  | 'login'
  | 'merchant.registered'
  | 'api_key.created'
  | 'api_key.revoked'
  | 'webhook_endpoint.created'
  | 'webhook_endpoint.updated'
  | 'webhook_endpoint.deleted'
  | 'refund.created'
  | 'payout.created'
  | 'reconciliation.run';

export interface AuditRecord {
  merchantId: string | null;
  actor: string;
  action: AuditAction;
  entityType?: string;
  entityId?: string;
  meta?: RequestMeta;
}

/**
 * Append-only audit trail (Section 11). Pass the transaction's EntityManager when the audited
 * change is part of one, so the audit row commits or rolls back with it.
 */
@Injectable()
export class AuditService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async record(
    record: AuditRecord,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO audit_log (merchant_id, actor, action, entity_type, entity_id, ip, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.merchantId,
        record.actor,
        record.action,
        record.entityType ?? null,
        record.entityId ?? null,
        record.meta?.ip ?? null,
        record.meta?.requestId ?? null,
      ],
    );
  }
}
