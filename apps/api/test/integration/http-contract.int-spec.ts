import { Body, Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { apiErrorSchema, readinessResponseSchema } from '@specagentify/shared';
import request from 'supertest';
import { z } from 'zod';
import { ZodValidationPipe } from '../../src/common/pipes/zod-validation.pipe';
import { Authenticated } from '../../src/authz/authz.decorators';
import { createTestApp } from './test-app';

const createThingSchema = z.strictObject({
  name: z.string().min(1).max(50),
  items: z.array(z.object({ qty: z.number().int().positive() })).max(10),
});

@Authenticated()
@Controller('test-contract')
class ContractTestController {
  @Post('things')
  create(
    @Body(new ZodValidationPipe(createThingSchema))
    body: z.infer<typeof createThingSchema>,
  ) {
    return { ok: true, name: body.name };
  }

  @Get('boom')
  boom(): never {
    throw new Error('connect ECONNREFUSED 10.1.2.3:5432 (password=hunter2)');
  }
}

describe('HTTP contract (errors, request ids, headers, health)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp([ContractTestController]);
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('serves liveness and readiness with the database up', async () => {
    await http().get('/api/health/live').expect(200);
    const ready = await http().get('/api/health/ready').expect(200);
    const body = readinessResponseSchema.parse(ready.body);
    expect(body.checks.db?.status).toBe('up');
  });

  it('returns a structured 404 whose requestId matches the header', async () => {
    const res = await http().get('/api/definitely-not-a-route').expect(404);
    const body = apiErrorSchema.parse(res.body);
    expect(body.code).toBe('NOT_FOUND');
    expect(body.requestId).toBe(res.headers['x-request-id']);
    expect(JSON.stringify(res.body)).not.toContain('definitely-not-a-route');
  });

  it('echoes a safe caller X-Request-Id and replaces an unsafe one', async () => {
    const safe = await http().get('/api/health/live').set('X-Request-Id', 'abc-123');
    expect(safe.headers['x-request-id']).toBe('abc-123');
    const unsafe = await http()
      .get('/api/health/live')
      .set('X-Request-Id', 'x'.repeat(200));
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('maps validation failures to field paths', async () => {
    const res = await http()
      .post('/api/test-contract/things')
      .send({ name: '', items: [{ qty: 1 }, { qty: 0 }], extra: true })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.requestId).toBeDefined();
    expect(Object.keys(res.body.details.fieldErrors).sort()).toEqual([
      'items.1.qty',
      'name',
    ]);
    expect(res.body.details.formErrors).toHaveLength(1); // unknown key "extra"
  });

  it('rejects malformed JSON and oversized bodies with stable codes', async () => {
    const malformed = await http()
      .post('/api/test-contract/things')
      .set('Content-Type', 'application/json')
      .send('{"name":')
      .expect(400);
    expect(malformed.body.code).toBe('BAD_REQUEST');

    const huge = await http()
      .post('/api/test-contract/things')
      .send({ name: 'x'.repeat(1_100_000), items: [] })
      .expect(413);
    expect(huge.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('hides internal error details on 500', async () => {
    const res = await http().get('/api/test-contract/boom').expect(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(
      /ECONNREFUSED|hunter2|10\.1\.2\.3|stack/,
    );
  });

  it('sets security headers and only allows configured CORS origins', async () => {
    const allowed = await http()
      .get('/api/health/live')
      .set('Origin', 'http://localhost:5173');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    expect(allowed.headers['x-powered-by']).toBeUndefined();
    expect(allowed.headers['access-control-allow-origin']).toBe(
      'http://localhost:5173',
    );

    const denied = await http()
      .get('/api/health/live')
      .set('Origin', 'https://evil.example');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
});
