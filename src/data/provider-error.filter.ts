import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { ProviderError } from './football-data-provider.js';

/** Falha do provedor externo vira 502, não 500. */
@Catch(ProviderError)
export class ProviderErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProviderErrorFilter.name);

  catch(error: ProviderError, host: ArgumentsHost): void {
    this.logger.warn(error.message);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.BAD_GATEWAY)
      .json({
        statusCode: HttpStatus.BAD_GATEWAY,
        error: 'Bad Gateway',
        message: `Provedor de dados "${error.provider}" indisponível`,
      });
  }
}
