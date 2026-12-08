import { Injectable, type PipeTransform } from '@nestjs/common';
import { toValidationErrorDetails } from '@specagentify/shared';
import type { z } from 'zod';
import { AppException } from '../errors/app-exception';

/** Validates a body/query/param with a shared Zod schema → 400 VALIDATION_FAILED. */
@Injectable()
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new AppException('VALIDATION_FAILED', {
        details: toValidationErrorDetails(result.error.issues),
      });
    }
    return result.data;
  }
}
