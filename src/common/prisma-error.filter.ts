import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import type { ApiErrorDto } from './api-error.js';

/**
 * Restrição do banco violada vira 4xx com código, nunca 500. As rotas
 * tratam os casos esperados antes; isto é a última defesa contra corrida.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaErrorFilter.name);

  catch(error: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const body = prismaErrorBody(error);
    const log = `${error.code} ${JSON.stringify(error.meta ?? {})}`;
    if (body.statusCode >= 500) this.logger.error(`${log} ${error.message}`);
    else this.logger.warn(log);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(body.statusCode)
      .json(body);
  }
}

/** Código do Postgres por trás do erro, quando o Prisma o repassa. */
function pgCode(error: Prisma.PrismaClientKnownRequestError): string | null {
  const meta = error.meta as Record<string, unknown> | undefined;
  const fromAdapter = meta?.driverAdapterError as
    { cause?: { originalCode?: string; code?: string } } | undefined;
  const code =
    fromAdapter?.cause?.originalCode ?? fromAdapter?.cause?.code ?? meta?.code;
  return typeof code === 'string' ? code : null;
}

export function prismaErrorBody(
  error: Prisma.PrismaClientKnownRequestError,
): ApiErrorDto {
  const conflict: ApiErrorDto = {
    statusCode: HttpStatus.CONFLICT,
    code: 'CONFLICT',
    message: 'Conflito com o estado atual; recarregue e tente de novo',
  };
  const invalid: ApiErrorDto = {
    statusCode: HttpStatus.BAD_REQUEST,
    code: 'VALIDATION',
    message: 'Valor fora das regras',
  };
  switch (error.code) {
    case 'P2002': // unique
    case 'P2003': // foreign key
    case 'P2034': // conflito de escrita / deadlock: o cliente tenta de novo
      return conflict;
    case 'P2000':
    case 'P2004': // check constraint
    case 'P2006':
    case 'P2007':
    case 'P2011':
    case 'P2012':
    case 'P2023':
      return invalid;
    case 'P2025':
      return {
        statusCode: HttpStatus.NOT_FOUND,
        code: 'NOT_FOUND',
        message: 'Registro não encontrado',
      };
  }
  switch (pgCode(error)) {
    case '23505':
    case '23503':
    case '40001':
    case '40P01':
      return conflict;
    case '55000': // regra de fase da liga (mata-mata, eliminado, liga encerrada)
      return {
        statusCode: HttpStatus.CONFLICT,
        code: 'PHASE_NOT_ALLOWED',
        message: 'A fase da liga não permite essa mudança',
      };
    case '23514':
    case '23502':
    case '22P02':
    case '22003':
      return invalid;
  }
  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'INTERNAL',
    message: 'Erro interno',
  };
}
