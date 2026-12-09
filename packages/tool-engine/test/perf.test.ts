import { describe, expect, it } from 'vitest';
import { generateTools } from '../src';
import { OPTS } from './helpers';

function bigDoc(operations: number): Record<string, unknown> {
  const schema = (depth: number): Record<string, unknown> =>
    depth === 0
      ? { type: 'string', description: 'leaf' }
      : {
          type: 'object',
          required: ['a'],
          properties: {
            a: schema(depth - 1),
            b: { type: 'integer' },
            createdAt: { type: 'string' },
            list: { type: 'array', items: schema(depth - 1) },
          },
        };
  const paths: Record<string, unknown> = {};
  for (let i = 0; i < operations / 2; i += 1) {
    paths[`/resources${i}/{id}`] = {
      get: {
        operationId: `get${i}`,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
        ],
        responses: {
          '200': { content: { 'application/json': { schema: schema(4) } } },
        },
      },
      put: {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: schema(4) } },
        },
        responses: {
          '200': { content: { 'application/json': { schema: schema(3) } } },
        },
      },
    };
  }
  return { openapi: '3.0.0', paths };
}

describe('performance budget', () => {
  it('generates 1,000 operations in under 2 seconds', () => {
    const doc = bigDoc(1000);
    const start = performance.now();
    const { tools } = generateTools(doc, OPTS);
    const elapsed = performance.now() - start;
    const budgetMs = process.env.CI ? 10_000 : 2_000;
    expect(tools).toHaveLength(1000);
    expect(elapsed).toBeLessThan(budgetMs);
  });
});
