import { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from '../common/auth/auth-context';
import { ApiError } from '../common/errors/api-error';
import { bearerToken } from './bearer';
import { AdminGuard } from './dashboard-auth.guard';

const contextWith = (auth?: AuthContext) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ auth }) }) }) as unknown as ExecutionContext;

describe('AdminGuard', () => {
  const guard = new AdminGuard();

  it('lets admins through', () => {
    expect(
      guard.canActivate(contextWith({ merchantId: 'x', role: 'admin', via: 'dashboard' })),
    ).toBe(true);
  });

  it('refuses merchants and anonymous callers with 403', () => {
    for (const auth of [
      { merchantId: 'x', role: 'merchant' as const, via: 'dashboard' as const },
      undefined,
    ]) {
      try {
        guard.canActivate(contextWith(auth));
        throw new Error('expected a 403');
      } catch (err) {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(403);
      }
    }
  });
});

describe('bearerToken', () => {
  const req = (authorization?: string) => ({ headers: { authorization } }) as Request;

  it('reads "Bearer <token>" case-insensitively and rejects anything else', () => {
    expect(bearerToken(req('Bearer abc'))).toBe('abc');
    expect(bearerToken(req('bearer abc'))).toBe('abc');
    expect(bearerToken(req('Basic abc'))).toBeNull();
    expect(bearerToken(req('Bearer'))).toBeNull();
    expect(bearerToken(req('Bearer a b'))).toBeNull();
    expect(bearerToken(req())).toBeNull();
  });
});
