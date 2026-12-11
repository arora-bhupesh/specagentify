import { describe, expect, it } from 'vitest';
import {
  createHookSchema,
  hookHeaderAllowed,
  hookStepsSchema,
  storedHookStepsSchema,
} from '../hooks/hook.schema';
import { inferJsonSchema } from '../hooks/infer-schema';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const TOOL = '22222222-2222-4222-8222-222222222222';

describe('hook steps', () => {
  it('accepts each phase’s steps and refuses the others’', () => {
    expect(
      hookStepsSchema('PRE').safeParse([
        { type: 'set_header', name: 'X-Tenant', value: 'acme' },
        { type: 'set_query', name: 'region', value: 'eu' },
        { type: 'set_arg_default', arg: 'limit', value: 20 },
        { type: 'rename_arg', from: 'q', to: 'query' },
      ]).success,
    ).toBe(true);
    expect(
      hookStepsSchema('POST').safeParse([
        { type: 'pick', path: 'data' },
        { type: 'omit', paths: ['[*].internal'] },
        { type: 'limit_array', max: 10 },
        { type: 'map_array', fields: ['id', 'name'] },
      ]).success,
    ).toBe(true);
    expect(
      hookStepsSchema('PRE').safeParse([{ type: 'pick', path: 'a' }]).success,
    ).toBe(false);
    expect(hookStepsSchema('ERROR').safeParse([]).success).toBe(false);
  });

  it('never lets a hook set credential or platform headers, or unsafe values', () => {
    for (const name of [
      'Authorization',
      'cookie',
      'Host',
      'X-Forwarded-For',
      'proxy-x',
      'sec-fetch',
    ]) {
      expect(hookHeaderAllowed(name)).toBe(false);
    }
    expect(hookHeaderAllowed('X-Tenant')).toBe(true);
    const bad = (step: object) => hookStepsSchema('PRE').safeParse([step]).success;
    expect(bad({ type: 'set_header', name: 'Authorization', value: 'x' })).toBe(false);
    expect(bad({ type: 'set_header', name: 'X-A', value: 'a\r\nInjected: 1' })).toBe(
      false,
    );
    expect(bad({ type: 'set_header', name: 'X-A', value: 'a\u0000' })).toBe(false);
    expect(bad({ type: 'set_header', name: 'X A', value: 'a' })).toBe(false);
    expect(bad({ type: 'rename_arg', from: 'a', to: '__proto__' })).toBe(false);
  });

  it('refuses bad paths and prototype keys in POST steps', () => {
    const ok = (step: object) => hookStepsSchema('POST').safeParse([step]).success;
    expect(ok({ type: 'pick', path: 'a..b' })).toBe(false);
    expect(ok({ type: 'omit', paths: ['__proto__.x'] })).toBe(false);
    expect(ok({ type: 'rename', path: 'a', to: 'constructor' })).toBe(false);
    expect(ok({ type: 'rename', path: 'a[0]', to: 'b' })).toBe(false);
    expect(ok({ type: 'rename', path: 'a[*].b', to: 'c' })).toBe(true);
  });

  it('checks error steps and reads stored rows leniently', () => {
    const ok = (step: object) => hookStepsSchema('ERROR').safeParse([step]).success;
    expect(
      ok({
        type: 'map_error',
        match: { kind: 'status', min: 500, max: 400 },
        message: 'x',
      }),
    ).toBe(false);
    expect(
      ok({ type: 'map_error', match: { kind: 'timeout' }, message: 'Try later' }),
    ).toBe(true);
    expect(ok({ type: 'retry', maxRetries: 3 })).toBe(false);
    expect(ok({ type: 'retry', maxRetries: 2, statuses: [503] })).toBe(true);
    const long = {
      type: 'map_error',
      match: { kind: 'timeout' },
      message: 'x'.repeat(600),
    };
    expect(ok(long)).toBe(false);
    expect(storedHookStepsSchema('ERROR').safeParse([long]).success).toBe(true);
  });
});

describe('createHookSchema', () => {
  it('enforces scope targets and steps', () => {
    const base = {
      phase: 'PRE',
      name: 'Tenant',
      steps: [{ type: 'set_header', name: 'X-Tenant', value: 'acme' }],
    };
    expect(createHookSchema.safeParse({ ...base, scope: 'ACCOUNT' }).success).toBe(
      true,
    );
    expect(createHookSchema.safeParse({ ...base, scope: 'PROJECT' }).success).toBe(
      false,
    );
    expect(
      createHookSchema.safeParse({
        ...base,
        scope: 'TOOL',
        projectId: PROJECT,
        toolId: TOOL,
        appliesTo: { tags: ['a'] },
      }).success,
    ).toBe(false);
    const issues = createHookSchema.safeParse({
      ...base,
      scope: 'ACCOUNT',
      steps: [{ type: 'nope' }],
    });
    expect(issues.success).toBe(false);
  });
});

describe('inferJsonSchema', () => {
  it('describes objects, and wraps arrays and scalars as hooked output is shaped', () => {
    expect(inferJsonSchema({ id: 1, name: 'a', tags: ['x'] })).toEqual({
      type: 'object',
      properties: {
        id: { type: 'integer' },
        name: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'name', 'tags'],
    });
    expect(inferJsonSchema([{ id: 1, a: 1 }, { id: 2.5 }])).toEqual({
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'number' }, a: { type: 'integer' } },
            required: ['id'],
          },
        },
      },
      required: ['items'],
    });
    expect(inferJsonSchema('ok')).toMatchObject({
      properties: { result: { type: 'string' } },
    });
  });
});
