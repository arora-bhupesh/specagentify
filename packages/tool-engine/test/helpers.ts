import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GenerateToolsOptions, GeneratedTool } from '../src';
import { generateTools } from '../src';

export const FIXTURES = [
  'petstore-3.0',
  'petstore-swagger2',
  'github-subset-3.1',
  'recursive',
  'form-and-multipart',
] as const;

export type FixtureName = (typeof FIXTURES)[number];

type Obj = Record<string, unknown>;

/** Loads a fixture; the recursive one gets real object cycles (as a dereferencer produces). */
export function loadFixture(name: FixtureName): Obj {
  const doc = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'),
  ) as Obj;
  if (name === 'recursive') linkCycles(doc);
  return doc;
}

/** Replaces each `x-link-back-to-node` placeholder with its enclosing `title: Node` schema. */
function linkCycles(root: Obj): void {
  const visit = (value: unknown, enclosingNode: Obj | undefined): void => {
    if (value === null || typeof value !== 'object') return;
    const obj = value as Obj;
    const node = !Array.isArray(obj) && obj.title === 'Node' ? obj : enclosingNode;
    for (const [key, child] of Object.entries(obj)) {
      if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
        if ((child as Obj)['x-link-back-to-node'] && node) {
          obj[key] = node;
          continue;
        }
      }
      visit(child, node);
    }
  };
  visit(root, undefined);
}

export const OPTS: GenerateToolsOptions = {
  projectSlug: 'petstore',
  includeProjectPrefix: true,
};

export function generate(name: FixtureName, opts: GenerateToolsOptions = OPTS) {
  return generateTools(loadFixture(name), opts);
}

export function toolByRef(tools: GeneratedTool[], ref: string): GeneratedTool {
  const t = tools.find((x) => x.sourceOperationRef === ref);
  if (!t)
    throw new Error(
      `No tool ${ref}; have ${tools.map((x) => x.sourceOperationRef).join(' | ')}`,
    );
  return t;
}
