import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { Merchant } from '../merchants/merchant.entity';
import { bearerToken } from './bearer';
import type { JwtPayload } from './auth.service';

/**
 * Dashboard routes: `Authorization: Bearer <JWT>`. The merchant is re-read on every request so a
 * disabled account (or a changed role) takes effect immediately, not when the token expires.
 */
@Injectable()
export class DashboardAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(req);
    if (!token) throw ApiError.unauthenticated('Log in to use the dashboard.');

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      throw ApiError.unauthenticated('Your session is invalid or has expired. Log in again.');
    }
    const merchant = await this.dataSource.getRepository(Merchant).findOneBy({ id: payload.sub });
    if (!merchant || merchant.status !== 'active') {
      throw ApiError.unauthenticated('Your session is invalid or has expired. Log in again.');
    }
    req.auth = { merchantId: merchant.id, role: merchant.role, via: 'dashboard' };
    return true;
  }
}

/** Admin-only routes. Use after DashboardAuthGuard. */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const auth = context.switchToHttp().getRequest<Request>().auth;
    if (auth?.role !== 'admin') throw ApiError.forbidden('This action needs an admin account.');
    return true;
  }
}
