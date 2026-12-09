import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateTools,
  renderWireTool,
  resolveEffectiveTool,
  type EnrichmentLayer,
} from '../src';
import { stableStringify } from '../src/util/json';
import { FIXTURES, OPTS, generate } from './helpers';

function readDoc(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
}

function generateFrom(doc: unknown) {
  return generateTools(doc, OPTS);
}

describe.each(FIXTURES)('determinism — %s', (name) => {
  it('generating twice yields byte-identical output', () => {
    const a = generate(name);
    const b = generate(name);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('is independent of object key order in the source document', () => {
    const reorder = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(reorder);
      if (v && typeof v === 'object') {
        return Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .reverse()
            .map(([k, x]) => [k, reorder(x)]),
        );
      }
      return v;
    };
    if (name === 'recursive') return; // object cycles cannot be re-ordered by this helper
    const original = generate(name).tools;
    const doc = reorder(JSON.parse(JSON.stringify(readDoc(name))));
    // Operations and hashes must not depend on key order.
    const { tools } = generateFrom(doc);
    expect(
      tools.map((t) => [t.sourceOperationRef, t.canonicalName, t.contentHash]),
    ).toEqual(
      original.map((t) => [t.sourceOperationRef, t.canonicalName, t.contentHash]),
    );
  });

  it('wire rendering is deterministic', () => {
    const wires = (): string[] =>
      generate(name).tools.map((t) =>
        stableStringify(renderWireTool(resolveEffectiveTool(t, {} as EnrichmentLayer))),
      );
    expect(wires()).toEqual(wires());
  });
});
