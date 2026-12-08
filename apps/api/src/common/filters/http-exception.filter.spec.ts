import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { AppException } from '../errors/app-exception';
import { normalizeException } from './http-exception.filter';

describe('normalizeException', () => {
  it('renders AppException with its code, hint, details and headers', () => {
    const result = normalizeException(
      new AppException('IDEMPOTENCY_IN_PROGRESS', { headers: { 'Retry-After': '1' } }),
    );
    expect(result).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_IN_PROGRESS',
      headers: { 'Retry-After': '1' },
    });
    expect(result.hint).toBeDefined();
  });

  it('maps framework exceptions by status and hides their wording', () => {
    expect(
      normalizeException(new NotFoundException('Cannot GET /api/secret-route')),
    ).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Resource not found',
    });
    expect(normalizeException(new ThrottlerException()).code).toBe('RATE_LIMITED');
    expect(normalizeException(new BadRequestException('x')).code).toBe('BAD_REQUEST');
  });

  it('never leaks internal error details on 5xx', () => {
    const result = normalizeException(
      new Error('connect ECONNREFUSED 10.0.0.5:5432 password=x'),
    );
    expect(result.status).toBe(500);
    expect(result.code).toBe('INTERNAL_ERROR');
    expect(result.message).not.toContain('ECONNREFUSED');
    expect(normalizeException(new HttpException('db down', 502)).message).not.toContain(
      'db down',
    );
  });

  it('maps body-parser errors', () => {
    expect(normalizeException({ type: 'entity.too.large', status: 413 }).code).toBe(
      'PAYLOAD_TOO_LARGE',
    );
    expect(
      normalizeException({ type: 'entity.parse.failed', status: 400 }),
    ).toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'Request body is not valid JSON',
    });
  });
});
