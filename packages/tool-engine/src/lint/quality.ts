import { MAX_DESCRIPTION } from '../constants';
import type { GeneratedToolLike } from '../effective/resolve-effective-tool';
import { isPlainObject } from '../util/json';
import type { LintFinding } from './types';

function countProperties(node: unknown, depth: number): number {
  if (depth > 16 || !isPlainObject(node)) return 0;
  let total = 0;
  if (isPlainObject(node.properties)) {
    for (const v of Object.values(node.properties))
      total += 1 + countProperties(v, depth + 1);
  }
  if (isPlainObject(node.items)) total += countProperties(node.items, depth + 1);
  return total;
}

export function qualityFindings(tool: GeneratedToolLike): LintFinding[] {
  const findings: LintFinding[] = [];
  const add = (f: LintFinding): void => {
    findings.push(f);
  };

  const description = tool.description.trim();
  if (description.length === 0) {
    add({
      code: 'missing_description',
      severity: 'error',
      path: 'description',
      message: 'Tool has no description',
      fix: 'Describe what the tool does and when to use it.',
    });
  } else if (description.length < 20) {
    add({
      code: 'description_too_short',
      severity: 'warning',
      path: 'description',
      message: `Description is only ${description.length} characters`,
      fix: 'Write at least one full sentence.',
    });
  }
  if (tool.description.length > MAX_DESCRIPTION) {
    add({
      code: 'description_too_long',
      severity: 'warning',
      path: 'description',
      message: `Description exceeds ${MAX_DESCRIPTION} characters`,
      fix: 'Shorten the description; move detail into argument descriptions.',
    });
  }

  const props = isPlainObject(tool.mcpInputSchema.properties)
    ? tool.mcpInputSchema.properties
    : {};
  const required = new Set(
    Array.isArray(tool.mcpInputSchema.required)
      ? (tool.mcpInputSchema.required as string[])
      : [],
  );
  for (const [name, schema] of Object.entries(props)) {
    const hasDescription =
      isPlainObject(schema) &&
      typeof schema.description === 'string' &&
      schema.description.trim().length > 0;
    if (hasDescription) continue;
    add(
      required.has(name)
        ? {
            code: 'required_arg_missing_description',
            severity: 'error',
            path: `mcpInputSchema.properties.${name}.description`,
            message: `Required argument "${name}" has no description`,
            fix: `Describe "${name}" so the model can fill it correctly.`,
          }
        : {
            code: 'arg_missing_description',
            severity: 'info',
            path: `mcpInputSchema.properties.${name}.description`,
            message: `Argument "${name}" has no description`,
          },
    );
  }

  const argCount = Object.keys(props).length;
  if (argCount > 15) {
    add({
      code: 'too_many_params',
      severity: 'warning',
      path: 'mcpInputSchema.properties',
      message: `Tool takes ${argCount} arguments (more than 15 hurts tool-call accuracy)`,
      fix: 'Hide rarely used arguments or split the tool.',
    });
  }

  const examples = (tool.metadata as Record<string, unknown>).examples;
  if (!Array.isArray(examples) || examples.length === 0) {
    add({
      code: 'no_examples',
      severity: 'info',
      path: 'metadata.examples',
      message: 'Tool has no examples',
    });
  }

  const op = tool.safety.operation;
  if ((op === 'list' || op === 'search') && !tool.metadata.pagination?.limitParam) {
    add({
      code: 'unbounded_list',
      severity: 'warning',
      path: 'mcpInputSchema.properties',
      message: 'List/search tool has no limit parameter; responses may be unbounded',
      fix: 'Add or expose a limit/page-size argument.',
    });
  }

  if (!tool.mcpOutputSchema) {
    add({
      code: 'output_schema_missing',
      severity: 'info',
      path: 'mcpOutputSchema',
      message: 'Tool has no output schema',
    });
  } else {
    const n = countProperties(tool.mcpOutputSchema, 0);
    if (n > 50) {
      add({
        code: 'output_schema_large',
        severity: 'warning',
        path: 'mcpOutputSchema',
        message: `Output schema has ${n} properties (more than 50 wastes context)`,
        fix: 'Trim the response shape to the fields agents need.',
      });
    }
  }
  return findings;
}
