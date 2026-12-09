import {
  dereferenceInternal,
  extractServers,
  normalizedBytes,
  parseSpecText,
  SpecInvalidError,
  specMeta,
} from './spec-parse';

const minimal = {
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1.2.0' },
  paths: {},
};

const invalid = (text: string): string => {
  try {
    parseSpecText(text);
  } catch (error) {
    expect(error).toBeInstanceOf(SpecInvalidError);
    return (error as Error).message;
  }
  throw new Error('expected SpecInvalidError');
};

describe('parseSpecText', () => {
  it('parses JSON and YAML (with a BOM)', () => {
    expect(parseSpecText(JSON.stringify(minimal)).format).toBe('json');
    const yaml = '﻿openapi: 3.1.0\ninfo:\n  title: Pets\n  version: "1"\npaths: {}\n';
    const parsed = parseSpecText(yaml);
    expect(parsed.format).toBe('yaml');
    expect(parsed.document.openapi).toBe('3.1.0');
  });

  it('accepts Swagger 2.0', () => {
    expect(
      parseSpecText('swagger: "2.0"\ninfo: {title: x, version: "1"}\npaths: {}')
        .document.swagger,
    ).toBe('2.0');
  });

  it('rejects documents that are not OpenAPI', () => {
    expect(invalid('{"openapi":"4.0.0","paths":{}}')).toContain('Only OpenAPI 3.x');
    expect(invalid('{"openapi":"3.0.0"}')).toContain('"paths"');
    expect(invalid('[]')).toContain('object');
    expect(invalid('   ')).toContain('empty');
  });

  it('never echoes spec text in errors', () => {
    const secret = 'sk_live_abcdef123456';
    expect(invalid(`{"openapi": "3.0.0", ${secret}}`)).not.toContain(secret);
    expect(invalid(`openapi: 3.0.0\npaths: [${secret}`)).not.toContain(secret);
  });

  it('refuses YAML alias bombs', () => {
    const lines = [
      'openapi: 3.0.0',
      'paths: {}',
      'a: &a ["x","x","x","x","x","x","x","x","x","x"]',
    ];
    let prev = 'a';
    for (let i = 0; i < 12; i++) {
      const name = `l${i}`;
      lines.push(`${name}: &${name} [${Array(10).fill(`*${prev}`).join(',')}]`);
      prev = name;
    }
    expect(() => parseSpecText(lines.join('\n'))).toThrow(SpecInvalidError);
  });

  it('refuses custom tags, multiple documents and duplicate keys', () => {
    expect(invalid('openapi: 3.0.0\npaths: !!js/function "x"')).toContain(
      'YAML is invalid',
    );
    expect(
      invalid('openapi: 3.0.0\npaths: {}\n---\nopenapi: 3.0.0\npaths: {}'),
    ).toContain('exactly one');
    expect(invalid('openapi: 3.0.0\npaths: {}\npaths: {}')).toContain(
      'YAML is invalid',
    );
  });

  it('refuses recursive aliases and deep nesting', () => {
    expect(invalid('openapi: 3.0.0\npaths: &p\n  x: *p')).toBeTruthy();
    const deep = `{"openapi":"3.0.0","paths":{},"x":${'['.repeat(100)}${']'.repeat(100)}}`;
    expect(invalid(deep)).toContain('nested too deeply');
  });

  it('drops prototype-polluting keys', () => {
    const doc = parseSpecText(
      '{"openapi":"3.0.0","paths":{"/a":{"__proto__":{"polluted":true},"get":{}}}}',
    ).document;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys((doc.paths as Record<string, unknown>)['/a'] as object)).toEqual(
      ['get'],
    );
  });

  it('normalises to JSON bytes that round-trip', () => {
    const { document } = parseSpecText(
      'openapi: 3.0.0\ninfo: {title: T, version: "2"}\npaths: {}',
    );
    expect(JSON.parse(normalizedBytes(document).toString('utf8'))).toEqual(document);
  });
});

describe('dereferenceInternal', () => {
  it('inlines internal refs, shares targets, and leaves recursion as $ref', () => {
    const doc: Record<string, unknown> = {
      openapi: '3.0.0',
      paths: {},
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: {
              child: { $ref: '#/components/schemas/Node' },
              alias: { $ref: '#/components/schemas/Alias' },
              again: { $ref: '#/components/schemas/Leaf' },
            },
          },
          Alias: { $ref: '#/components/schemas/Leaf' },
          Leaf: { type: 'string' },
        },
      },
    };
    const out = dereferenceInternal(doc) as {
      components: { schemas: Record<string, { properties: Record<string, unknown> }> };
    };
    const node = out.components.schemas.Node!;
    expect(node.properties.child).toEqual({ $ref: '#/components/schemas/Node' });
    expect(node.properties.alias).toEqual({ type: 'string' });
    expect(node.properties.alias).toBe(node.properties.again);
    // The input is never mutated.
    expect((doc.components as typeof out.components).schemas.Alias).toEqual({
      $ref: '#/components/schemas/Leaf',
    });
  });

  it('never resolves external, file or URL refs (no I/O)', () => {
    const doc: Record<string, unknown> = {
      openapi: '3.0.0',
      paths: {},
      a: { $ref: '/etc/passwd' },
      b: { $ref: 'http://169.254.169.254/latest/meta-data' },
      c: { $ref: 'other.yaml#/components/schemas/X' },
      d: { $ref: '#/__proto__/polluted' },
      e: { $ref: '#/does/not/exist' },
    };
    const out = dereferenceInternal(doc);
    expect(out.a).toEqual({ $ref: '/etc/passwd' });
    expect(out.b).toEqual({ $ref: 'http://169.254.169.254/latest/meta-data' });
    expect(out.c).toEqual({ $ref: 'other.yaml#/components/schemas/X' });
    expect(out.d).toEqual({ $ref: '#/__proto__/polluted' });
    expect(out.e).toEqual({ $ref: '#/does/not/exist' });
  });
});

describe('servers and meta', () => {
  it('fills server variables with defaults and skips relative URLs', () => {
    expect(
      extractServers({
        openapi: '3.0.0',
        paths: {},
        servers: [
          {
            url: 'https://{region}.api.example.com/v1',
            variables: { region: { default: 'eu' } },
            description: 'Prod',
          },
          { url: '/relative' },
          { url: 'ftp://x.example.com' },
        ],
      }),
    ).toEqual([{ url: 'https://eu.api.example.com/v1', description: 'Prod' }]);
  });

  it('builds Swagger 2 servers from host and basePath', () => {
    expect(
      extractServers({
        swagger: '2.0',
        paths: {},
        host: 'api.example.com',
        basePath: '/v2',
        schemes: ['https'],
      }),
    ).toEqual([{ url: 'https://api.example.com/v2', description: null }]);
  });

  it('reads title and version', () => {
    expect(specMeta(minimal)).toEqual({ title: 'Pets', version: '1.2.0' });
    expect(specMeta({ openapi: '3.0.0', paths: {} })).toEqual({
      title: null,
      version: null,
    });
  });
});
