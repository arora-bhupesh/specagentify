import type { GeneratedToolLike } from '../effective/resolve-effective-tool';
import { isPlainObject } from '../util/json';

export interface TextField {
  path: string;
  text: string;
}

const MAX_DEPTH = 32;
const META_TEXT_KEYS = ['disambiguation', 'defaultBehavior'] as const;
const META_LIST_KEYS = [
  'confidenceHints',
  'avoidWhen',
  'requires',
  'relatedTools',
  'responseShapeHints',
] as const;

function walkSchema(
  node: unknown,
  path: string,
  depth: number,
  out: TextField[],
): void {
  if (depth > MAX_DEPTH || !isPlainObject(node)) return;
  for (const [key, value] of Object.entries(node)) {
    const here = `${path}.${key}`;
    if ((key === 'description' || key === 'title') && typeof value === 'string') {
      out.push({ path: here, text: value });
    } else if (key === 'enum' && Array.isArray(value)) {
      value.forEach((v, i) => {
        if (typeof v === 'string') out.push({ path: `${here}[${i}]`, text: v });
      });
    } else if (key === 'properties' && isPlainObject(value)) {
      for (const [pk, pv] of Object.entries(value))
        walkSchema(pv, `${here}.${pk}`, depth + 1, out);
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walkSchema(v, `${here}[${i}]`, depth + 1, out));
    } else if (isPlainObject(value)) {
      walkSchema(value, here, depth + 1, out);
    }
  }
}

/** Every piece of text an LLM could read for this tool, with its location. */
export function collectTextFields(tool: GeneratedToolLike): TextField[] {
  const out: TextField[] = [{ path: 'description', text: tool.description }];
  out.push({
    path: 'structuredDescription.context',
    text: tool.structuredDescription.context,
  });
  tool.structuredDescription.constraints.forEach((c, i) =>
    out.push({ path: `structuredDescription.constraints[${i}]`, text: c }),
  );
  walkSchema(tool.mcpInputSchema, 'mcpInputSchema', 0, out);
  if (tool.mcpOutputSchema) walkSchema(tool.mcpOutputSchema, 'mcpOutputSchema', 0, out);

  const meta = tool.metadata as Record<string, unknown>;
  for (const key of META_TEXT_KEYS) {
    const v = meta[key];
    if (typeof v === 'string') out.push({ path: `metadata.${key}`, text: v });
  }
  for (const key of META_LIST_KEYS) {
    const v = meta[key];
    if (Array.isArray(v)) {
      v.forEach((s, i) => {
        if (typeof s === 'string') out.push({ path: `metadata.${key}[${i}]`, text: s });
      });
    }
  }
  if (Array.isArray(meta.examples)) {
    meta.examples.forEach((ex, i) => {
      if (isPlainObject(ex) && typeof ex.description === 'string') {
        out.push({ path: `metadata.examples[${i}].description`, text: ex.description });
      }
    });
  }
  return out;
}
