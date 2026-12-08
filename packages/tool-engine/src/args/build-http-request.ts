import type { ArgBinding, HttpRequestPlan, RequestableTool } from '../types';
import { isDangerousKey, isPlainObject } from '../util/json';
import { trimCharEnd } from '../util/text';
import { parsePointer, setByPointer } from './pointer';
import { serializeQueryParam, serializeSimple } from './serialize';

export type ToolArgumentErrorCode =
  | 'missing_required_arg'
  | 'invalid_arg'
  | 'invalid_base_url'
  | 'unsupported_content_type';

/** Thrown for caller mistakes; the executor maps it to an MCP tool error. */
export class ToolArgumentError extends Error {
  constructor(
    readonly code: ToolArgumentErrorCode,
    message: string,
    readonly arg?: string,
  ) {
    super(message);
    this.name = 'ToolArgumentError';
  }
}

/** Header names an argument may never set. */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'cookie',
  'set-cookie',
]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function isMissing(value: unknown): boolean {
  return value === undefined || value === null;
}

function hasOwn(args: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(args, key);
}

/**
 * Rebuilds the exact upstream HTTP request from MCP arguments using the
 * tool's `argMap` (D6, fixes W1). `baseUrl` comes from the project
 * environment (D7) and is never influenced by arguments.
 */
export function buildHttpRequest(
  tool: RequestableTool,
  args: Record<string, unknown>,
  baseUrl: string,
): HttpRequestPlan {
  const valueOf = (b: ArgBinding): unknown =>
    hasOwn(args, b.arg) ? args[b.arg] : undefined;

  // ---- required check ----
  for (const b of tool.argMap) {
    if (b.required && isMissing(valueOf(b))) {
      throw new ToolArgumentError(
        'missing_required_arg',
        `Missing required argument "${b.arg}"`,
        b.arg,
      );
    }
  }

  // ---- path ----
  let path = tool.canonicalPath;
  for (const b of tool.argMap) {
    if (b.in !== 'path') continue;
    const value = valueOf(b);
    if (isMissing(value)) continue;
    if (value === '.' || value === '..') {
      throw new ToolArgumentError(
        'invalid_arg',
        `Argument "${b.arg}" must not be a dot segment`,
        b.arg,
      );
    }
    const encoded = serializeSimple(value, b.explode ?? false, true);
    if (encoded === '' || encoded === '.' || encoded === '..') {
      throw new ToolArgumentError(
        'invalid_arg',
        `Argument "${b.arg}" is empty or a dot segment`,
        b.arg,
      );
    }
    path = path.split(`{${b.name}}`).join(encoded);
  }
  const openIdx = path.indexOf('{');
  if (openIdx !== -1 && path.indexOf('}', openIdx + 1) !== -1) {
    throw new ToolArgumentError(
      'missing_required_arg',
      'Path template has unresolved parameters',
    );
  }

  // ---- query ----
  const pairs: string[] = [];
  for (const b of tool.argMap) {
    if (b.in !== 'query') continue;
    pairs.push(
      ...serializeQueryParam(b.name, valueOf(b), b.style ?? 'form', b.explode ?? true),
    );
  }

  // ---- headers ----
  const headers: Record<string, string> = {};
  for (const b of tool.argMap) {
    if (b.in !== 'header') continue;
    const value = valueOf(b);
    if (isMissing(value)) continue;
    const lower = b.name.toLowerCase();
    if (
      !HEADER_NAME.test(b.name) ||
      FORBIDDEN_HEADERS.has(lower) ||
      lower.startsWith('proxy-')
    ) {
      throw new ToolArgumentError(
        'invalid_arg',
        `Header "${b.name}" cannot be set`,
        b.arg,
      );
    }
    const text = serializeSimple(value, b.explode ?? false, false);
    if (/[\r\n\0]/.test(text)) {
      throw new ToolArgumentError(
        'invalid_arg',
        `Header value for "${b.arg}" contains control characters`,
        b.arg,
      );
    }
    headers[lower] = text;
  }

  // ---- url ----
  const base = trimCharEnd(baseUrl.trim(), '/');
  if (/[?#]/.test(base)) {
    throw new ToolArgumentError(
      'invalid_base_url',
      'Base URL must not contain a query string or fragment',
    );
  }
  let url = `${base}${path}`;
  if (pairs.length > 0) url += `?${pairs.join('&')}`;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      throw new Error('protocol');
  } catch {
    throw new ToolArgumentError(
      'invalid_base_url',
      'Base URL is not a valid http(s) URL',
    );
  }

  const plan: HttpRequestPlan = { method: tool.method, url, headers };

  // ---- body ----
  const bodyBindings = tool.argMap.filter((b) => b.in === 'body');
  // Body fields keep an explicit `null` (nullable schemas, PATCH-style clears);
  // only `undefined` means "not provided".
  const present = bodyBindings.filter((b) =>
    b.in === 'body' && b.pointer === ''
      ? !isMissing(valueOf(b))
      : valueOf(b) !== undefined,
  );
  const bodyRequired = bodyBindings.some((b) => b.in === 'body' && b.bodyRequired);
  if (present.length > 0 || bodyRequired) {
    const contentType = (bodyBindings[0] as Extract<ArgBinding, { in: 'body' }>)
      .contentType;
    if (contentType === 'multipart/form-data') {
      throw new ToolArgumentError(
        'unsupported_content_type',
        'multipart/form-data bodies are not supported',
      );
    }
    const whole = present.find((b) => b.in === 'body' && b.pointer === '');
    let json: unknown;
    if (whole) {
      json = valueOf(whole);
    } else {
      const root: Record<string, unknown> = {};
      for (const b of present) {
        if (b.in !== 'body') continue;
        try {
          parsePointer(b.pointer);
          setByPointer(root, b.pointer, valueOf(b));
        } catch (e) {
          throw new ToolArgumentError('invalid_arg', (e as Error).message, b.arg);
        }
      }
      json = root;
    }

    if (contentType === 'application/x-www-form-urlencoded') {
      if (!isPlainObject(json)) {
        throw new ToolArgumentError('invalid_arg', 'Form bodies must be objects');
      }
      const form = Object.entries(json)
        .filter(([k]) => !isDangerousKey(k))
        .flatMap(([k, v]) => serializeQueryParam(k, v, 'form', true))
        .join('&');
      plan.body = { contentType, form };
    } else {
      plan.body = { contentType: 'application/json', json };
    }
  }
  return plan;
}
