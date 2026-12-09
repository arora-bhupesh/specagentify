/**
 * Pure, I/O-free handling of untrusted OpenAPI text (S05):
 * parse (JSON or YAML) → harden → validate root → normalise to JSON bytes →
 * dereference internal `#/` refs. Error messages never echo spec content.
 */
import { DANGEROUS_KEYS, parsePointer } from '@specagentify/tool-engine';
import { parseAllDocuments } from 'yaml';

export class SpecInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpecInvalidError';
  }
}

export type SpecDocument = Record<string, unknown>;

const MAX_DEPTH = 64;
const MAX_NODES = 2_000_000;
const MAX_YAML_ALIASES = 100;
const MAX_REF_HOPS = 20;
const MAX_SERVERS = 10;
const MAX_META_LENGTH = 200;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Parses JSON (if it looks like JSON) or a single YAML document. */
export function parseSpecText(text: string): {
  document: SpecDocument;
  format: 'json' | 'yaml';
} {
  const body = text.replace(/^\uFEFF/, '');
  const trimmed = body.trimStart();
  if (trimmed.length === 0) throw new SpecInvalidError('The spec is empty.');
  try {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        // V8 messages can quote the input; never echo it.
        throw new SpecInvalidError('The JSON could not be parsed.');
      }
      return { document: validateRoot(harden(parsed)), format: 'json' };
    }
    return { document: validateRoot(harden(parseYaml(body))), format: 'yaml' };
  } catch (error) {
    if (error instanceof SpecInvalidError) throw error;
    if (error instanceof RangeError) {
      throw new SpecInvalidError('The document is nested too deeply.');
    }
    throw new SpecInvalidError('The spec could not be parsed.');
  }
}

function parseYaml(text: string): unknown {
  const documents = parseAllDocuments(text, {
    schema: 'core',
    uniqueKeys: true,
    customTags: [],
    prettyErrors: false,
  });
  if (!Array.isArray(documents)) {
    throw new SpecInvalidError('The YAML could not be parsed.');
  }
  if (documents.length !== 1) {
    throw new SpecInvalidError('The YAML must contain exactly one document.');
  }
  const doc = documents[0]!;
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    const line = problem.linePos?.[0]?.line;
    // Unknown tags only warn (and become strings) in `yaml`; treat as errors.
    throw new SpecInvalidError(
      `The YAML is invalid${line ? ` near line ${line}` : ''} (${problem.code}).`,
    );
  }
  try {
    return doc.toJS({ maxAliasCount: MAX_YAML_ALIASES });
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new SpecInvalidError('The YAML uses too many aliases.');
  }
}

/**
 * Iterative depth-first walk (no recursion to overflow): caps depth and node
 * count, drops prototype-polluting keys, and rejects cycles (YAML aliases can
 * create them) and anything that isn't plain JSON.
 */
export function harden(value: unknown): unknown {
  type Frame = { node: unknown; depth: number } | { leave: object };
  const work: Frame[] = [{ node: value, depth: 0 }];
  const onPath = new Set<object>();
  let nodes = 0;
  while (work.length > 0) {
    const frame = work.pop()!;
    if ('leave' in frame) {
      onPath.delete(frame.leave);
      continue;
    }
    const { node, depth } = frame;
    nodes += 1;
    if (nodes > MAX_NODES) throw new SpecInvalidError('The document is too large.');
    if (depth > MAX_DEPTH)
      throw new SpecInvalidError('The document is nested too deeply.');
    if (typeof node === 'number' && !Number.isFinite(node)) {
      throw new SpecInvalidError('The document contains a non-finite number.');
    }
    if (
      node === null ||
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      continue;
    }
    const plain =
      Array.isArray(node) ||
      (typeof node === 'object' && Object.getPrototypeOf(node) === Object.prototype);
    if (!plain) throw new SpecInvalidError('The document contains unsupported values.');
    if (onPath.has(node)) {
      throw new SpecInvalidError(
        'The document refers to itself (recursive YAML aliases).',
      );
    }
    onPath.add(node);
    work.push({ leave: node });
    if (Array.isArray(node)) {
      for (const child of node) work.push({ node: child, depth: depth + 1 });
      continue;
    }
    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (DANGEROUS_KEYS.has(key)) {
        delete record[key];
        continue;
      }
      work.push({ node: record[key], depth: depth + 1 });
    }
  }
  return value;
}

function validateRoot(value: unknown): SpecDocument {
  if (!isObject(value))
    throw new SpecInvalidError('The spec must be a JSON/YAML object.');
  const openapi = value.openapi;
  const swagger = value.swagger;
  const isOas3 = typeof openapi === 'string' && /^3\.\d+(\.\d+)?$/.test(openapi);
  const isSwagger2 = swagger === '2.0' || swagger === 2;
  if (!isOas3 && !isSwagger2) {
    throw new SpecInvalidError(
      'Only OpenAPI 3.x and Swagger 2.0 documents are supported.',
    );
  }
  if (!isObject(value.paths)) throw new SpecInvalidError('The spec has no "paths".');
  return value;
}

/** Canonical bytes stored in object storage; the worker regenerates from these. */
export function normalizedBytes(document: SpecDocument): Buffer {
  return Buffer.from(JSON.stringify(document), 'utf8');
}

/**
 * Replaces internal `{ "$ref": "#/…" }` objects with their (shared) targets,
 * in place. External, file and URL refs are left untouched, so tool-engine
 * reports `unresolved_ref` and nothing is ever fetched. Cycles become object
 * cycles, which tool-engine cuts; shared targets are bounded by its node
 * budget. Linear: every node is visited once.
 */
export function dereferenceInternal(document: SpecDocument): SpecDocument {
  const visited = new Set<object>();
  const stack: unknown[] = [document];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object' || visited.has(node)) continue;
    visited.add(node);
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index++) {
        const target = resolveRef(document, node[index]);
        if (target !== undefined) node[index] = target;
        stack.push(target ?? node[index]);
      }
      continue;
    }
    for (const [key, child] of Object.entries(node)) {
      const target = resolveRef(document, child);
      if (target === undefined) {
        stack.push(child);
        continue;
      }
      // Replace an EXISTING own key only, and never through a setter:
      // defineProperty can't hit `__proto__`, and prototype keys were
      // already dropped by `harden` (skipped again here for safety).
      if (DANGEROUS_KEYS.has(key) || !Object.prototype.hasOwnProperty.call(node, key))
        continue;
      Object.defineProperty(node, key, {
        value: target,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      stack.push(target);
    }
  }
  return document;
}

function resolveRef(document: SpecDocument, value: unknown): unknown {
  let current = value;
  for (let hop = 0; hop < MAX_REF_HOPS; hop++) {
    if (!isObject(current) || typeof current.$ref !== 'string') {
      return hop === 0 ? undefined : current;
    }
    const ref = current.$ref;
    if (!ref.startsWith('#/') && ref !== '#') return hop === 0 ? undefined : current;
    let tokens: string[];
    try {
      tokens = parsePointer(decodeURIComponent(ref.slice(1)));
    } catch {
      return undefined;
    }
    let target: unknown = document;
    for (const token of tokens) {
      if (DANGEROUS_KEYS.has(token) || target === null || typeof target !== 'object') {
        return undefined;
      }
      target = (target as Record<string, unknown>)[token];
    }
    if (target === undefined) return undefined;
    current = target;
  }
  return undefined;
}

export interface SpecMeta {
  title: string | null;
  version: string | null;
}

export function specMeta(document: SpecDocument): SpecMeta {
  const info = isObject(document.info) ? document.info : {};
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim()
      ? value.trim().slice(0, MAX_META_LENGTH)
      : null;
  return { title: text(info.title), version: text(info.version) };
}

/**
 * Absolute http(s) base URLs declared by the spec, with server variables
 * replaced by their defaults (OAS 3) or built from host/basePath (Swagger 2).
 */
export function extractServers(
  document: SpecDocument,
): Array<{ url: string; description: string | null }> {
  const out: Array<{ url: string; description: string | null }> = [];
  const add = (raw: string, description: unknown): void => {
    if (out.length >= MAX_SERVERS) return;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
      const value = url.toString().replace(/\/$/, '');
      if (out.some((s) => s.url === value)) return;
      out.push({
        url: value,
        description:
          typeof description === 'string' && description.trim()
            ? description.trim().slice(0, MAX_META_LENGTH)
            : null,
      });
    } catch {
      // Relative or templated URLs can't become an environment.
    }
  };
  if (Array.isArray(document.servers)) {
    for (const server of document.servers) {
      if (!isObject(server) || typeof server.url !== 'string') continue;
      const variables = isObject(server.variables) ? server.variables : {};
      const url = server.url.replace(/\{([^{}]+)\}/g, (match, name: string) => {
        const variable = variables[name];
        return isObject(variable) && typeof variable.default === 'string'
          ? variable.default
          : match;
      });
      if (!url.includes('{')) add(url, server.description);
    }
  } else if (typeof document.host === 'string') {
    const schemes = Array.isArray(document.schemes) ? document.schemes : ['https'];
    const basePath = typeof document.basePath === 'string' ? document.basePath : '';
    for (const scheme of schemes) {
      if (scheme === 'https' || scheme === 'http')
        add(`${scheme}://${document.host}${basePath}`, null);
    }
  }
  return out;
}
