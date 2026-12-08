import { HttpStatus, Injectable, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { ApiError } from './api-error.js';

/**
 * Valida o corpo com um schema Zod. A classe do DTO continua existindo só
 * para o Swagger; quem valida é o schema.
 */
@Injectable()
export class ZodPipe<S extends z.ZodType> implements PipeTransform<
  unknown,
  z.infer<S>
> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.infer<S> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      'VALIDATION',
      result.error.issues
        .map((i) => `${i.path.join('.') || 'corpo'}: ${i.message}`)
        .join('; '),
      result.error.issues.map((i) => ({ path: i.path, message: i.message })),
    );
  }
}
