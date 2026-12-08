import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { ApiError } from '../common/api-error.js';
import type { Env } from '../config/env.js';
import { type AuthedRequest, IS_INTERNAL, IS_PUBLIC } from './decorators.js';
import { JwtVerifier } from './jwt-verifier.js';

/**
 * Guard global: toda rota exige o JWT do Supabase no Authorization, exceto
 * as marcadas com @Public(). As marcadas com @Internal() exigem a chave de
 * serviço do Supabase no lugar do JWT.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: JwtVerifier,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) {
      return true;
    }
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = bearer(req.headers.authorization);

    if (this.reflector.getAllAndOverride<boolean>(IS_INTERNAL, targets)) {
      this.checkServiceKey(token);
      return true;
    }

    req.user = await this.verifier.verify(token);
    return true;
  }

  private checkServiceKey(token: string): void {
    const key = this.config.get('SUPABASE_SERVICE_ROLE_KEY', { infer: true });
    if (!key) {
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'AUTH_NOT_CONFIGURED',
        'Chave de serviço não configurada (SUPABASE_SERVICE_ROLE_KEY)',
      );
    }
    const a = Buffer.from(token);
    const b = Buffer.from(key);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw ApiError.forbidden('Rota interna: exige a chave de serviço');
    }
  }
}

function bearer(header: string | undefined): string {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!match?.[1]) {
    throw new ApiError(
      HttpStatus.UNAUTHORIZED,
      'UNAUTHORIZED',
      'Envie Authorization: Bearer <token>',
    );
  }
  return match[1];
}
