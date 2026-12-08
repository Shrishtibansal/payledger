import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { actorOf, AuthContext, RequestMeta } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { generateApiKey, hashApiKey } from './api-key-secret';
import { ApiKey, presentApiKey } from './api-key.entity';

@Injectable()
export class ApiKeysService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async list(merchantId: string) {
    const keys = await this.dataSource
      .getRepository(ApiKey)
      .find({ where: { merchantId }, order: { createdAt: 'DESC', id: 'DESC' } });
    return keys.map(presentApiKey);
  }

  /** The full secret is returned ONCE, here. Only its hash is stored. */
  async create(auth: AuthContext, name: string, meta: RequestMeta) {
    const secret = generateApiKey();
    const key = await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(ApiKey);
      const saved = await repo.save(
        repo.create({
          merchantId: auth.merchantId,
          name,
          prefix: secret.slice(0, 12),
          last4: secret.slice(-4),
          keyHash: hashApiKey(secret),
        }),
      );
      await this.audit.record(
        {
          merchantId: auth.merchantId,
          actor: actorOf(auth),
          action: 'api_key.created',
          entityType: 'api_key',
          entityId: saved.id,
          meta,
        },
        m,
      );
      return saved;
    });
    return { ...presentApiKey(key), secret };
  }

  /** Revoking twice is harmless and returns the same key; another merchant's key is a 404. */
  async revoke(auth: AuthContext, id: string, meta: RequestMeta) {
    return this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(ApiKey);
      const key = await repo.findOneBy({ id, merchantId: auth.merchantId });
      if (!key) throw ApiError.notFound('api_key', id);
      if (!key.revokedAt) {
        key.revokedAt = new Date();
        await repo.update({ id, merchantId: auth.merchantId }, { revokedAt: key.revokedAt });
        await this.audit.record(
          {
            merchantId: auth.merchantId,
            actor: actorOf(auth),
            action: 'api_key.revoked',
            entityType: 'api_key',
            entityId: id,
            meta,
          },
          m,
        );
      }
      return presentApiKey(key);
    });
  }
}
