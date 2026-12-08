import { Injectable, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import type { MerchantRole, RequestMeta } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { Merchant, presentMerchant } from '../merchants/merchant.entity';
import { hashPassword, verifyPassword } from './password';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export interface JwtPayload {
  sub: string; // merchant id
  role: MerchantRole;
}

@Injectable()
export class AuthService implements OnModuleInit {
  /** Verified when the email is unknown, so "no such user" takes as long as "wrong password". */
  private dummyHash = '';

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await hashPassword('dummy-password-for-timing');
  }

  async register(input: { name: string; email: string; password: string }, meta: RequestMeta) {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hashPassword(input.password);
    let merchant: Merchant;
    try {
      merchant = await this.dataSource.transaction(async (m) => {
        const created = await m
          .getRepository(Merchant)
          .save(
            m
              .getRepository(Merchant)
              .create({
                name: input.name.trim(),
                email,
                passwordHash,
                status: 'active',
                role: 'merchant',
              }),
          );
        await this.audit.record(
          {
            merchantId: created.id,
            actor: `merchant:${created.id}`,
            action: 'merchant.registered',
            entityType: 'merchant',
            entityId: created.id,
            meta,
          },
          m,
        );
        return created;
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ApiError(
          409,
          'invalid_request',
          'email_taken',
          'An account with this email already exists.',
          { param: 'email' },
        );
      }
      throw err;
    }
    return this.session(merchant);
  }

  async login(input: { email: string; password: string }, meta: RequestMeta) {
    const email = input.email.trim().toLowerCase();
    const merchant = await this.dataSource
      .getRepository(Merchant)
      .createQueryBuilder('m')
      .addSelect('m.passwordHash')
      .where('m.email = :email', { email })
      .getOne();

    const ok = await verifyPassword(merchant?.passwordHash ?? this.dummyHash, input.password);
    // One message for every failure: never reveal whether the email exists.
    if (!merchant || !ok || merchant.status !== 'active') {
      throw new ApiError(
        401,
        'authentication_error',
        'invalid_credentials',
        'Incorrect email or password.',
      );
    }
    await this.audit.record({
      merchantId: merchant.id,
      actor: `merchant:${merchant.id}`,
      action: 'login',
      meta,
    });
    return this.session(merchant);
  }

  private async session(merchant: Merchant) {
    const payload: JwtPayload = { sub: merchant.id, role: merchant.role };
    return {
      token: await this.jwt.signAsync(payload),
      token_type: 'Bearer' as const,
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      merchant: presentMerchant(merchant),
    };
  }
}
