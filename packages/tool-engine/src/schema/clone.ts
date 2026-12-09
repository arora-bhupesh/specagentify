import { DANGEROUS_KEYS, LIMITS } from '../constants';
import type { JsonSchemaObject } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';
import { sanitizeText } from '../util/text';
import type { DiagnosticSink } from './diagnostics';
import {
  MCP_STRIP_KEYS,
  applyNullable,
  collapseObjectUnions,
  mergeAllOf,
  normalizeFileType,
  titleUnionBranches,
} from './simplify';

export interface WalkOptions {
  /** `faithful` keeps the source shape; `mcp` simplifies for LLM consumption. */
  mode: 'faithful' | 'mcp';
  /** `input` drops readOnly props, `output` drops writeOnly props (mcp mode). */
  direction: 'input' | 'output';
  diagnostics: DiagnosticSink;
  sourceOperationRef?: string;
  simplifyUnions?: boolean;
}

const SCHEMA_KEYS = new Set([
  'items',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'propertyNames',
]);
const SCHEMA_ARRAY_KEYS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const SCHEMA_MAP_KEYS = new Set([
  'definitions',
  '$defs',
  'patternProperties',
  'dependentSchemas',
]);
const TEXT_KEYS = new Set(['description', 'title']);

/** Shared by every node of one walk (see `LIMITS.maxSchemaNodes`). */
export interface NodeBudget {
  left: number;
  reported: boolean;
}

export const newNodeBudget = (): NodeBudget => ({
  left: LIMITS.maxSchemaNodes,
  reported: false,
});

interface State {
  ancestors: Set<object>;
  depth: number;
  label: string;
  budget: NodeBudget;
}

/**
 * Cycle-safe, limit-aware schema walker. Dereferenced documents can contain
 * object cycles, so every output is built fresh and recursion is cut at the
 * first re-entry of an ancestor.
 */
export function transformSchema(schema: unknown, opts: WalkOptions): JsonSchemaObject {
  return walk(schema, opts, {
    ancestors: new Set(),
    depth: 0,
    label: 'schema',
    budget: newNodeBudget(),
  });
}

function report(opts: WalkOptions, code: string, message: string, path: string): void {
  opts.diagnostics.add({
    code,
    severity: 'warning',
    message,
    path,
    ...(opts.sourceOperationRef ? { sourceOperationRef: opts.sourceOperationRef } : {}),
  });
}

function walk(node: unknown, opts: WalkOptions, state: State): JsonSchemaObject {
  if (node === true) return {};
  if (node === false) return { not: {} };
  if (!isPlainObject(node)) return {};

  state.budget.left -= 1;
  if (state.budget.left < 0) {
    if (!state.budget.reported) {
      state.budget.reported = true;
      report(
        opts,
        'schema_too_large',
        `Schema has more than ${LIMITS.maxSchemaNodes} nodes; truncated at ${state.label}`,
        state.label,
      );
    }
    return { description: '(schema too large)' };
  }

  if (typeof node.$ref === 'string' && Object.keys(node).length === 1) {
    report(opts, 'unresolved_ref', `Unresolved $ref ${node.$ref}`, state.label);
    return { description: '(unresolved reference)' };
  }
  if (state.ancestors.has(node)) {
    const name = typeof node.title === 'string' ? node.title : state.label;
    report(
      opts,
      'recursive_schema',
      `Recursive schema cut at ${state.label}`,
      state.label,
    );
    return { type: 'object', description: `(recursive: ${name})` };
  }
  if (state.depth >= LIMITS.maxSchemaDepth) {
    report(
      opts,
      'schema_depth_exceeded',
      `Schema deeper than ${LIMITS.maxSchemaDepth}`,
      state.label,
    );
    return { type: 'object', description: '(schema too deep)' };
  }

  state.ancestors.add(node);
  try {
    const child = (value: unknown, label: string): JsonSchemaObject =>
      walk(value, opts, {
        ancestors: state.ancestors,
        depth: state.depth + 1,
        label,
        budget: state.budget,
      });

    let out: JsonSchemaObject = {};
    const dropped = new Set<string>();

    for (const [key, value] of Object.entries(node)) {
      if (isDangerousKey(key)) continue;
      if (opts.mode === 'mcp' && (MCP_STRIP_KEYS.has(key) || key.startsWith('x-')))
        continue;

      if (key === 'properties' && isPlainObject(value)) {
        const props: Record<string, unknown> = {};
        let count = 0;
        for (const [pk, pv] of Object.entries(value)) {
          if (isDangerousKey(pk)) continue;
          if (count >= LIMITS.maxPropertiesPerObject) {
            report(
              opts,
              'too_many_properties',
              `More than ${LIMITS.maxPropertiesPerObject} properties at ${state.label}; extras dropped`,
              state.label,
            );
            break;
          }
          if (opts.mode === 'mcp' && isPlainObject(pv)) {
            if (opts.direction === 'input' && pv.readOnly === true) {
              dropped.add(pk);
              continue;
            }
            if (opts.direction === 'output' && pv.writeOnly === true) {
              dropped.add(pk);
              continue;
            }
          }
          props[pk] = child(pv, `${state.label}.${pk}`);
          count += 1;
        }
        out.properties = props;
      } else if (SCHEMA_KEYS.has(key)) {
        out[key] =
          typeof value === 'boolean' ? value : child(value, `${state.label}.${key}`);
      } else if (SCHEMA_ARRAY_KEYS.has(key) && Array.isArray(value)) {
        out[key] = value.map((v, i) => child(v, `${state.label}.${key}[${i}]`));
      } else if (SCHEMA_MAP_KEYS.has(key) && isPlainObject(value)) {
        const map: Record<string, unknown> = {};
        for (const [mk, mv] of Object.entries(value)) {
          if (!isDangerousKey(mk)) map[mk] = child(mv, `${state.label}.${key}.${mk}`);
        }
        out[key] = map;
      } else if (TEXT_KEYS.has(key) && typeof value === 'string') {
        const s = sanitizeText(value);
        if (s.strippedInvisible) {
          report(
            opts,
            'stripped_invisible_chars',
            `Invisible characters removed from ${key}`,
            state.label,
          );
        }
        out[key] = s.text;
      } else {
        out[key] = plainCopy(value, new Set(), 0, state.budget);
      }
    }

    if (Array.isArray(out.required)) {
      // Only drop names we removed ourselves; `required` may legitimately
      // reference properties defined in a sibling `allOf` branch.
      out.required = out.required.filter(
        (r): r is string =>
          typeof r === 'string' && !dropped.has(r) && !DANGEROUS_KEYS.has(r),
      );
      if ((out.required as unknown[]).length === 0) delete out.required;
    }

    if (opts.mode === 'mcp') {
      out = normalizeFileType(out);
      out = applyNullable(out);
      out = mergeAllOf(out);
      out = titleUnionBranches(out);
      if (opts.simplifyUnions) out = collapseObjectUnions(out);
    }
    return out;
  } finally {
    state.ancestors.delete(node);
  }
}

/** Cycle-safe deep copy for plain JSON-like values (enum, default, const…). */
export function plainCopy(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  budget: NodeBudget = newNodeBudget(),
): unknown {
  budget.left -= 1;
  if (budget.left < 0) return undefined;
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ||
      typeof value === 'symbol' ||
      typeof value === 'bigint'
      ? undefined
      : value;
  }
  if (ancestors.has(value) || depth > LIMITS.maxSchemaDepth) return undefined;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((v) => plainCopy(v, ancestors, depth + 1, budget));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isDangerousKey(k)) continue;
      const copied = plainCopy(v, ancestors, depth + 1, budget);
      if (copied !== undefined) out[k] = copied;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}
