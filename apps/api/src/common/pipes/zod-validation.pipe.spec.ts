import { z } from 'zod';
import { AppException } from '../errors/app-exception';
import { ZodValidationPipe } from './zod-validation.pipe';

describe('ZodValidationPipe', () => {
  const schema = z.object({
    name: z.string().min(1),
    tags: z.array(z.string().max(3)),
  });

  it('returns parsed value on success', () => {
    const pipe = new ZodValidationPipe(schema);
    expect(pipe.transform({ name: 'ok', tags: [] })).toEqual({ name: 'ok', tags: [] });
  });

  it('throws VALIDATION_FAILED with dotted field paths', () => {
    const pipe = new ZodValidationPipe(schema);
    let error: unknown;
    try {
      pipe.transform({ name: '', tags: ['ok', 'toolong'] });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AppException);
    const appError = error as AppException;
    expect(appError.code).toBe('VALIDATION_FAILED');
    expect(appError.getStatus()).toBe(400);
    expect(
      Object.keys((appError.details as { fieldErrors: object }).fieldErrors).sort(),
    ).toEqual(['name', 'tags.1']);
  });
});
