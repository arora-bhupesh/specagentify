import { Body, Controller, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { Idempotent } from '../../src/common/idempotency/idempotent.decorator';
import { AppException } from '../../src/common/errors/app-exception';
import { Authenticated } from '../../src/authz/authz.decorators';
import { createTestApp } from './test-app';

let calls = 0;
let failNext = false;
let slowNext = false;

@Authenticated()
@Controller('test-idempotency')
class IdempotencyTestController {
  @Idempotent()
  @Post('orders')
  async create(@Body() body: { item: string }) {
    calls += 1;
    if (slowNext) {
      slowNext = false;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    if (failNext) {
      failNext = false;
      throw new AppException('CONFLICT');
    }
    return { orderNo: calls, item: body.item };
  }
}

describe('Idempotency-Key', () => {
  let app: NestExpressApplication;
  const post = (key: string | null, body: object) => {
    const req = request(app.getHttpServer())
      .post('/api/test-idempotency/orders')
      .send(body);
    return key === null ? req : req.set('Idempotency-Key', key);
  };

  beforeAll(async () => {
    app = await createTestApp([IdempotencyTestController]);
  });

  beforeEach(() => {
    calls = 0;
    failNext = false;
    slowNext = false;
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires the header on @Idempotent routes', async () => {
    const res = await post(null, { item: 'a' }).expect(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(calls).toBe(0);
  });

  it('rejects malformed keys', async () => {
    const res = await post('x'.repeat(129), { item: 'a' }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('replays the stored response for a retried request', async () => {
    const first = await post('key-replay', { item: 'book' }).expect(201);
    const second = await post('key-replay', { item: 'book' }).expect(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(calls).toBe(1);
  });

  it('treats key order in the body as the same request', async () => {
    await post('key-order', { item: 'pen', qty: 1 }).expect(201);
    await post('key-order', { qty: 1, item: 'pen' }).expect(201);
    expect(calls).toBe(1);
  });

  it('rejects reuse of a key with a different request', async () => {
    await post('key-conflict', { item: 'one' }).expect(201);
    const res = await post('key-conflict', { item: 'two' }).expect(409);
    expect(res.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(calls).toBe(1);
  });

  it('lets the client retry after the handler failed', async () => {
    failNext = true;
    await post('key-retry', { item: 'x' }).expect(409);
    await post('key-retry', { item: 'x' }).expect(201);
    expect(calls).toBe(2);
  });

  it('answers 409 IN_PROGRESS to a concurrent duplicate', async () => {
    slowNext = true;
    const [a, b] = await Promise.all([
      post('key-concurrent', { item: 'slow' }),
      new Promise((resolve) => setTimeout(resolve, 100)).then(() =>
        post('key-concurrent', { item: 'slow' }),
      ),
    ]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(409);
    expect(b.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    expect(b.headers['retry-after']).toBe('1');
    expect(calls).toBe(1);
  });
});
