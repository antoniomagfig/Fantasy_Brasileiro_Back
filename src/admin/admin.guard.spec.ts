import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { AdminGuard } from './admin.guard.js';

const ADMIN = '6f1c1b1e-1111-4111-8111-111111111111';

function guard(admins: string[]) {
  const config = { get: vi.fn(() => admins) };
  return new AdminGuard(config as unknown as ConfigService<Env, true>);
}

function ctx(user?: { id: string }): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('AdminGuard', () => {
  it('deixa passar quem está em ADMIN_USER_IDS, sem diferenciar maiúsculas', () => {
    expect(guard([ADMIN]).canActivate(ctx({ id: ADMIN.toUpperCase() }))).toBe(
      true,
    );
  });

  it('recusa outro usuário com 403', () => {
    expect(() =>
      guard([ADMIN]).canActivate(ctx({ id: crypto.randomUUID() })),
    ).toThrow(/administração/);
  });

  it('recusa todo mundo com a lista vazia ou sem usuário', () => {
    expect(() => guard([]).canActivate(ctx({ id: ADMIN }))).toThrow();
    expect(() => guard([ADMIN]).canActivate(ctx())).toThrow();
  });
});
