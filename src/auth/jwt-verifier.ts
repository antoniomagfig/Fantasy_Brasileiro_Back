import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createRemoteJWKSet,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import { ApiError } from '../common/api-error.js';
import type { Env } from '../config/env.js';
import type { AuthUser } from './auth-user.js';

const AUDIENCE = 'authenticated';

/**
 * Valida o access token do Supabase Auth.
 *
 * - Com SUPABASE_JWT_SECRET: HS256 com o segredo legado do projeto.
 * - Senão, com SUPABASE_URL: chaves assimétricas publicadas no JWKS
 *   (`/auth/v1/.well-known/jwks.json`), com cache do jose.
 *
 * Em ambos os casos confere audiência "authenticated", expiração e, quando
 * SUPABASE_URL existe, o emissor `${SUPABASE_URL}/auth/v1`.
 */
@Injectable()
export class JwtVerifier {
  private readonly secret: Uint8Array | null;
  private readonly jwks: JWTVerifyGetKey | null;
  private readonly issuer: string | undefined;

  constructor(config: ConfigService<Env, true>) {
    const url = config.get('SUPABASE_URL', { infer: true });
    const secret = config.get('SUPABASE_JWT_SECRET', { infer: true });
    const base = url?.replace(/\/+$/, '');
    this.issuer = base ? `${base}/auth/v1` : undefined;
    this.secret = secret ? new TextEncoder().encode(secret) : null;
    this.jwks =
      !secret && base
        ? createRemoteJWKSet(new URL(`${base}/auth/v1/.well-known/jwks.json`))
        : null;
  }

  get configured(): boolean {
    return this.secret !== null || this.jwks !== null;
  }

  async verify(token: string): Promise<AuthUser> {
    if (!this.configured) {
      throw new ApiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'AUTH_NOT_CONFIGURED',
        'Autenticação não configurada (SUPABASE_URL ou SUPABASE_JWT_SECRET)',
      );
    }
    let payload: JWTPayload;
    try {
      const options = { audience: AUDIENCE, issuer: this.issuer };
      payload = this.secret
        ? (
            await jwtVerify(token, this.secret, {
              ...options,
              algorithms: ['HS256'],
            })
          ).payload
        : (await jwtVerify(token, this.jwks!, options)).payload;
    } catch (err) {
      throw unauthorized(describe(err));
    }
    if (!payload.sub) throw unauthorized('Token sem sub');
    const meta =
      payload.user_metadata && typeof payload.user_metadata === 'object'
        ? (payload.user_metadata as Record<string, unknown>)
        : {};
    return {
      id: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : null,
      role: typeof payload.role === 'string' ? payload.role : AUDIENCE,
      signupName: metaString(meta.display_name) ?? metaString(meta.name),
      signupTeamName: metaString(meta.team_name),
    };
  }
}

function metaString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function unauthorized(message: string): ApiError {
  return new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
}

function describe(err: unknown): string {
  if (err instanceof joseErrors.JWTExpired) return 'Token expirado';
  if (err instanceof joseErrors.JWTClaimValidationFailed)
    return `Token inválido (${err.claim})`;
  return 'Token inválido';
}
