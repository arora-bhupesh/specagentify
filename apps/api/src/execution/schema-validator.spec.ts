import { normaliseSchema, SchemaValidator } from './schema-validator';

describe('SchemaValidator', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1 },
      tags: { type: 'array', prefixItems: [{ type: 'string' }], items: false },
      code: { type: 'string', pattern: '^[a-z\\_]+$' },
      size: { type: 'integer', format: 'int32' },
    },
    required: ['name'],
    additionalProperties: false,
  };

  it('accepts valid args and lists issues for invalid ones', () => {
    const validator = new SchemaValidator();
    expect(validator.validate('t:1', schema, { name: 'Rex', size: 3 })).toEqual({
      ok: true,
    });
    const outcome = validator.validate('t:1', schema, { tags: ['a', 'b'], extra: 1 });
    expect(outcome).toMatchObject({ ok: false, reason: 'invalid' });
    const paths =
      outcome.ok || outcome.reason !== 'invalid'
        ? []
        : outcome.issues.map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['/name', '/extra', '/tags']));
  });

  it('enforces 2020-12 keywords the engine emits', () => {
    const validator = new SchemaValidator();
    const outcome = validator.validate('t:2', schema, { name: 'x', tags: [1] });
    expect(outcome.ok).toBe(false);
  });

  it('tolerates spec patterns that are not valid unicode regexes', () => {
    const validator = new SchemaValidator();
    expect(validator.validate('t:3', schema, { name: 'x', code: 'a_b' })).toEqual({
      ok: true,
    });
    const odd = {
      type: 'object',
      properties: { q: { type: 'string', pattern: '(?i)abc' } },
    };
    expect(validator.validate('t:4', odd, { q: 'anything' })).toEqual({ ok: true });
  });

  it('refuses non-object args', () => {
    const validator = new SchemaValidator();
    for (const args of [null, [], 'x', 3]) {
      expect(validator.validate('t:5', schema, args)).toMatchObject({
        ok: false,
        reason: 'invalid',
      });
    }
  });

  it('reports a schema that cannot compile as broken (and caches it)', () => {
    const validator = new SchemaValidator();
    const broken = { type: 'object', properties: { a: { $ref: '#/$defs/missing' } } };
    expect(validator.validate('t:6', broken, {})).toEqual({
      ok: false,
      reason: 'schema',
    });
    expect(validator.validate('t:6', broken, {})).toEqual({
      ok: false,
      reason: 'schema',
    });
  });

  it('turns OAS 3.0 boolean exclusive bounds into 2020-12 numbers', () => {
    expect(
      normaliseSchema({
        type: 'number',
        minimum: 0,
        exclusiveMinimum: true,
        maximum: 9,
      }),
    ).toEqual({ type: 'number', exclusiveMinimum: 0, maximum: 9 });
    const validator = new SchemaValidator();
    const bounded = {
      type: 'object',
      properties: { n: { type: 'number', minimum: 0, exclusiveMinimum: true } },
    };
    expect(validator.validate('t:7', bounded, { n: 0 }).ok).toBe(false);
    expect(validator.validate('t:7', bounded, { n: 1 }).ok).toBe(true);
  });
});
