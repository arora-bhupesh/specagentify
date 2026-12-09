import { Prisma } from '@specagentify/database';
import { z } from 'zod';
import { AppException } from '../common/errors/app-exception';
import {
  classifyJobError,
  NonRetryableJobError,
  RetryableJobError,
  safeMessage,
} from './errors';
import { defineJob, jsonByteLength, queueForJobType } from './job-contract';
import { retryDelayMs } from './retry-policy';

describe('job contracts', () => {
  it('derives the queue from the job name', () => {
    expect(queueForJobType('import.openapi.v1')).toBe('import');
    expect(queueForJobType('maintenance.retention-sweep.v12')).toBe('maintenance');
    const job = defineJob({
      type: 'enrichment.tool.v1',
      operationType: 'SCHEMA_ENRICHMENT',
      input: z.object({}),
    });
    expect(job.queue).toBe('enrichment');
    expect(job.maxAttempts).toBe(3);
  });

  it.each([
    'import.openapi',
    'unknown.job.v1',
    'import.Openapi.v1',
    'import.x.v0',
    'import..v1',
  ])('rejects malformed job name %s', (type) => {
    expect(() => queueForJobType(type)).toThrow('Invalid job type');
  });

  it('measures JSON size in UTF-8 bytes', () => {
    expect(jsonByteLength(undefined)).toBe(0);
    expect(jsonByteLength({ a: 'é' })).toBe(Buffer.byteLength('{"a":"é"}'));
  });
});

describe('classifyJobError', () => {
  it('honours explicit retry intent', () => {
    expect(
      classifyJobError(new RetryableJobError('UPSTREAM_429', 'Rate limited', 5_000)),
    ).toEqual({
      retryable: true,
      code: 'UPSTREAM_429',
      message: 'Rate limited',
      retryAfterMs: 5_000,
    });
    expect(
      classifyJobError(new NonRetryableJobError('BAD_SPEC', 'Spec is invalid'))
        .retryable,
    ).toBe(false);
  });

  it('never retries validation errors or 4xx', () => {
    const zod = z.object({ a: z.string() }).safeParse({});
    expect(classifyJobError(zod.error).retryable).toBe(false);
    expect(classifyJobError(new AppException('NOT_FOUND')).retryable).toBe(false);
  });

  it('retries 5xx, 429, network and connection errors', () => {
    expect(classifyJobError(new AppException('SERVICE_UNAVAILABLE')).retryable).toBe(
      true,
    );
    expect(classifyJobError(new AppException('RATE_LIMITED')).retryable).toBe(true);
    expect(
      classifyJobError(Object.assign(new Error('x'), { code: 'ECONNRESET' })).code,
    ).toBe('NETWORK_ERROR');
    const pool = new Prisma.PrismaClientKnownRequestError('pool', {
      code: 'P2024',
      clientVersion: 'test',
    });
    expect(classifyJobError(pool).retryable).toBe(true);
  });

  it('does not retry data constraint violations', () => {
    const unique = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: 'test',
    });
    expect(classifyJobError(unique)).toMatchObject({
      retryable: false,
      code: 'DATA_CONSTRAINT',
    });
  });

  it('hides unknown error text behind a generic message', () => {
    const result = classifyJobError(
      new Error('connect to postgres://admin:pw@db failed'),
    );
    expect(result).toMatchObject({ retryable: true, code: 'INTERNAL_ERROR' });
    expect(result.message).not.toContain('pw');
  });
});

describe('safeMessage', () => {
  it('strips credentials, query strings and fragments from URLs', () => {
    expect(
      safeMessage('GET https://user:secret@api.x.com/v1/a?token=abc#frag failed'),
    ).toBe('GET https://api.x.com/v1/a failed');
    expect(safeMessage('amqps://u:p@broker.example.com/vhost')).toBe(
      'amqps://broker.example.com/vhost',
    );
  });

  it('keeps an @ in the path, which is not a credential', () => {
    expect(safeMessage('https://x.com/users/@me')).toBe('https://x.com/users/@me');
  });

  it('caps by code point without splitting surrogate pairs', () => {
    const capped = safeMessage('😀'.repeat(5_000));
    expect(Array.from(capped)).toHaveLength(4_000);
    expect(capped.endsWith('…')).toBe(true);
    expect(capped).not.toMatch(/[\uD800-\uDBFF]…$/);
  });

  it('stays fast on adversarial input', () => {
    const started = performance.now();
    safeMessage('a.'.repeat(50_000) + '://');
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('retryDelayMs', () => {
  const noJitter = (): number => 0.5;

  it('uses the 10 s / 1 m / 10 m tiers', () => {
    expect(retryDelayMs(1, undefined, noJitter)).toBe(10_000);
    expect(retryDelayMs(2, undefined, noJitter)).toBe(60_000);
    expect(retryDelayMs(3, undefined, noJitter)).toBe(600_000);
    expect(retryDelayMs(9, undefined, noJitter)).toBe(600_000);
  });

  it('jitters within ±20%', () => {
    expect(retryDelayMs(1, undefined, () => 0)).toBe(8_000);
    expect(retryDelayMs(1, undefined, () => 1)).toBe(12_000);
  });

  it('prefers Retry-After, capped at an hour', () => {
    expect(retryDelayMs(1, 3_000)).toBe(3_000);
    expect(retryDelayMs(1, 10 * 60 * 60 * 1000)).toBe(60 * 60 * 1000);
  });
});
