import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { requestIdOf } from '../request-id';

export type MerchantRole = 'merchant' | 'admin';

/** Who is calling. Set by ApiAuthGuard (/v1) or DashboardAuthGuard (dashboard routes). */
export interface AuthContext {
  merchantId: string;
  role: MerchantRole;
  via: 'api_key' | 'dashboard';
  /** Set when the caller used an API key. */
  apiKeyId?: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

/** The actor string written to the audit log, e.g. "merchant:<uuid>" or "api_key:<uuid>". */
export function actorOf(auth: AuthContext): string {
  return auth.via === 'api_key' ? `api_key:${auth.apiKeyId}` : `merchant:${auth.merchantId}`;
}

/** Injects the AuthContext; a guard must have run first. */
export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<Request>().auth;
  if (!auth) throw new Error('@Auth() used on a route without an auth guard');
  return auth;
});

/** Request facts the audit log needs. */
export interface RequestMeta {
  requestId: string;
  ip: string | null;
}

export const Meta = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestMeta => {
  const req = ctx.switchToHttp().getRequest<Request>();
  return { requestId: requestIdOf(req), ip: req.ip ?? null };
});
