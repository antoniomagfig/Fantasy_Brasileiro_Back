import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from './auth-user.js';

export const IS_PUBLIC = 'auth:public';
export const IS_INTERNAL = 'auth:internal';

/** Rota sem login (saúde, dados do provedor, Swagger). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Rota só para a chave de serviço (jobs e operação). */
export const Internal = () => SetMetadata(IS_INTERNAL, true);

export type AuthedRequest = Request & { user?: AuthUser };

/** Usuário do JWT, preenchido pelo AuthGuard. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => {
    const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
    if (!user) throw new Error('CurrentUser usado em rota pública');
    return user;
  },
);
