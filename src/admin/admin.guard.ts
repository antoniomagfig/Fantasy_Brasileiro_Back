import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthedRequest } from '../auth/decorators.js';
import { ApiError } from '../common/api-error.js';
import type { Env } from '../config/env.js';

/**
 * Só os admins da plataforma (ADMIN_USER_IDS) passam. Roda depois do
 * AuthGuard global, que já validou o JWT e preencheu req.user.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(ctx: ExecutionContext): boolean {
    const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
    const admins = this.config.get('ADMIN_USER_IDS', { infer: true });
    if (!user || !admins.includes(user.id.toLowerCase())) {
      throw ApiError.forbidden('Só a administração do jogo acessa esta área');
    }
    return true;
  }
}
