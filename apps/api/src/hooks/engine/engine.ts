import {
  DELETE,
  type ErrorHookStep,
  getAt,
  HOOK_BUDGET_MS,
  type HookPhase,
  type HookStep,
  type HookTraceRow,
  MAX_HOOKS_PER_PHASE,
  MISSING,
  parsePath,
  type PathSegment,
  policyAppliesToSchema,
  type PostHookStep,
  type PreHookStep,
  storedHookStepsSchema,
  updateAt,
} from '@specagentify/shared';
import type { ToolFacts } from '../../policies/policy-resolver';

/**
 * The hook engine (S14): pure functions, no I/O. Selection and order,
 * then one runner per phase. Nothing here mutates its input, builds objects
 * with dynamic property writes, or runs user code.
 */

export interface HookRecord {
  id: string;
  name: string;
  scope: 'ACCOUNT' | 'PROJECT' | 'TOOL';
  phase: HookPhase;
  projectId: string | null;
  toolId: string | null;
  steps: unknown;
  appliesTo: unknown;
  priority: number;
  enabled: boolean;
  createdAt: Date;
}

/** A hook ready to run: its steps parsed. */
export interface ReadyHook {
  name: string;
  steps: HookStep[];
}

export type HookFailureCode = 'HOOK_INVALID' | 'HOOK_TIMEOUT';

export class HookFailure extends Error {
  constructor(
    readonly code: HookFailureCode,
    readonly hook: string | undefined,
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
  }
}

export interface TraceRow extends HookTraceRow {
  hook?: string;
}

/**
 * The 50 ms budget, shared by the phases of one call. Only time spent
 * running hooks counts (inside `run`), never the upstream call between
 * phases.
 */
export class HookClock {
  private spent = 0;
  private since: number | undefined;
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly budgetMs = HOOK_BUDGET_MS,
  ) {}
  run<T>(fn: () => T): T {
    if (this.since !== undefined) return fn(); // already timing
    this.since = this.now();
    try {
      return fn();
    } finally {
      this.spent += this.now() - this.since;
      this.since = undefined;
    }
  }
  check(hook: string | undefined): void {
    const running = this.since === undefined ? 0 : this.now() - this.since;
    if (this.spent + running > this.budgetMs) {
      throw new HookFailure('HOOK_TIMEOUT', hook, 'over the time budget');
    }
  }
}

const SCOPE_RANK = { ACCOUNT: 0, PROJECT: 1, TOOL: 2 } as const;

/** Workspace → project → tool, then priority (high first), age, id. */
export function orderHooks<T extends HookRecord>(hooks: readonly T[]): T[] {
  return [...hooks].sort(
    (a, b) =>
      SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] ||
      b.priority - a.priority ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
}

function appliesTo(hook: HookRecord, projectId: string, tool: ToolFacts): boolean {
  if (hook.scope === 'TOOL')
    return hook.toolId === tool.id && hook.projectId === projectId;
  if (hook.scope === 'PROJECT' && hook.projectId !== projectId) return false;
  if (hook.appliesTo === null || hook.appliesTo === undefined) return true;
  const filter = policyAppliesToSchema.safeParse(hook.appliesTo);
  // An unreadable filter can't be honoured: treat the hook as applying, so
  // its steps (validated below) fail closed rather than silently skip.
  if (!filter.success) return true;
  if (filter.data.tags) {
    const own = new Set(tool.tags.map((t) => t.toLowerCase()));
    if (!filter.data.tags.some((t) => own.has(t.toLowerCase()))) return false;
  }
  if (filter.data.safety === 'read' && !tool.readOnly) return false;
  if (filter.data.safety === 'write' && tool.readOnly) return false;
  return true;
}

/**
 * The enabled hooks of `phase` that apply to a tool, in order, with steps
 * parsed. Fails closed (`HOOK_INVALID`) on unreadable steps or more than
 * `MAX_HOOKS_PER_PHASE`: skipping one could send a request for the wrong
 * tenant.
 */
export function selectHooks(
  hooks: readonly HookRecord[],
  phase: HookPhase,
  projectId: string,
  tool: ToolFacts,
): ReadyHook[] {
  const chosen = orderHooks(
    hooks.filter(
      (h) => h.enabled && h.phase === phase && appliesTo(h, projectId, tool),
    ),
  );
  if (chosen.length > MAX_HOOKS_PER_PHASE) {
    throw new HookFailure('HOOK_INVALID', undefined, 'too_many_hooks');
  }
  return chosen.map((h) => {
    const steps = storedHookStepsSchema(phase).safeParse(h.steps);
    if (!steps.success)
      throw new HookFailure('HOOK_INVALID', h.name, 'unreadable_steps');
    return { name: h.name, steps: steps.data };
  });
}

/** Whether any enabled POST hook applies (registry: output schema). */
export function hasResponseHooks(
  hooks: readonly HookRecord[],
  projectId: string,
  tool: ToolFacts,
): boolean {
  return hooks.some(
    (h) => h.enabled && h.phase === 'POST' && appliesTo(h, projectId, tool),
  );
}

// --- helpers -----------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function segments(path: string | undefined): PathSegment[] {
  if (!path) return [];
  const parsed = parsePath(path);
  // Stored steps were validated; an unparsable path here is a stored-row bug.
  if (!parsed.ok) throw new HookFailure('HOOK_INVALID', undefined, 'bad_path');
  return parsed.segments;
}

type Runner<T> = (
  value: T,
  step: number,
) => { value: T; changed: boolean; note: string };

function runSteps<S extends HookStep, T>(
  hooks: readonly ReadyHook[],
  initial: T,
  clock: HookClock,
  trace: TraceRow[],
  run: (step: S) => Runner<T> | undefined,
): T {
  return clock.run(() => {
    let value = initial;
    for (const hook of hooks) {
      hook.steps.forEach((raw, index) => {
        const runner = run(raw as S);
        if (!runner) return;
        const result = runner(value, index);
        value = result.value;
        trace.push({
          hook: hook.name,
          step: index,
          type: raw.type,
          outcome: result.changed ? 'applied' : 'noop',
          note: result.note,
        });
        clock.check(hook.name);
      });
    }
    return value;
  });
}

// --- PRE ----------------------------------------------------------------------

export type Args = Record<string, unknown>;

/** Argument steps. Returns the arguments and the names a hook touched. */
export function runArgHooks(
  hooks: readonly ReadyHook[],
  args: Args,
  clock: HookClock,
  trace: TraceRow[] = [],
): { args: Args; touched: Set<string> } {
  const touched = new Set<string>();
  const out = runSteps<PreHookStep, Map<string, unknown>>(
    hooks,
    new Map(Object.entries(args)),
    clock,
    trace,
    (step) => {
      switch (step.type) {
        case 'set_arg_default':
          return (map) => {
            if (map.has(step.arg) && map.get(step.arg) !== undefined) {
              return { value: map, changed: false, note: `${step.arg} was given` };
            }
            touched.add(step.arg);
            const next = new Map(map).set(step.arg, step.value);
            return { value: next, changed: true, note: `${step.arg} defaulted` };
          };
        case 'remove_arg':
          return (map) => {
            if (!map.has(step.arg))
              return { value: map, changed: false, note: `no ${step.arg}` };
            touched.add(step.arg);
            const next = new Map(map);
            next.delete(step.arg);
            return { value: next, changed: true, note: `${step.arg} removed` };
          };
        case 'rename_arg':
          return (map) => {
            if (!map.has(step.from)) {
              return { value: map, changed: false, note: `no ${step.from}` };
            }
            touched.add(step.from).add(step.to);
            const next = new Map(map);
            const value = next.get(step.from);
            next.delete(step.from);
            next.set(step.to, value);
            return { value: next, changed: true, note: `${step.from} → ${step.to}` };
          };
        default:
          return undefined;
      }
    },
  );
  return { args: Object.fromEntries(out), touched };
}

export interface RequestParts {
  url: string;
  headers: Record<string, string>;
}

function setQuery(url: string, name: string, value: string): string {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const withoutHash = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = withoutHash.indexOf('?');
  const base = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const lower = name.toLowerCase();
  const pairs = (queryAt === -1 ? '' : withoutHash.slice(queryAt + 1))
    .split('&')
    .filter(Boolean)
    .filter((pair) => {
      const raw = pair.split('=')[0] ?? '';
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw.replace(/\+/g, ' '));
      } catch {
        // keep the raw name
      }
      return decoded.toLowerCase() !== lower;
    });
  pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  return `${base}?${pairs.join('&')}${hash}`;
}

/**
 * Header and query steps on the request plan, before credentials are
 * applied (which always win). Hooks beat values the agent's arguments set.
 */
export function runRequestHooks(
  hooks: readonly ReadyHook[],
  request: RequestParts,
  clock: HookClock,
  trace: TraceRow[] = [],
): RequestParts {
  return runSteps<PreHookStep, RequestParts>(hooks, request, clock, trace, (step) => {
    switch (step.type) {
      case 'set_header':
        return (req) => {
          const lower = step.name.toLowerCase();
          const headers = Object.fromEntries([
            ...Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== lower),
            [step.name, step.value],
          ]);
          return {
            value: { ...req, headers },
            changed: true,
            note: `${step.name} set`,
          };
        };
      case 'set_query':
        return (req) => ({
          value: { ...req, url: setQuery(req.url, step.name, step.value) },
          changed: true,
          note: `${step.name} set`,
        });
      default:
        return undefined;
    }
  });
}

// --- POST ---------------------------------------------------------------------

function projectFields(
  item: Record<string, unknown>,
  fields: PathSegment[][],
): unknown {
  let out: unknown = {};
  for (const segs of fields) {
    const value = getAt(item, segs);
    if (value === MISSING) continue;
    // Key-only paths: build the nested objects on the way.
    out = segs.reduceRight<(current: unknown) => unknown>(
      (inner, seg) => (current) => {
        const record = isRecord(current) ? current : {};
        const key = (seg as { key: string }).key;
        const next = inner(
          Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined,
        );
        return Object.fromEntries([
          ...Object.entries(record).filter(([k]) => k !== key),
          [key, next],
        ]);
      },
      () => value,
    )(out);
  }
  return out;
}

/** Steps on a 2xx JSON body. Arrays stay arrays (W12). */
export function runResponseHooks(
  hooks: readonly ReadyHook[],
  body: unknown,
  clock: HookClock,
  trace: TraceRow[] = [],
): unknown {
  return runSteps<PostHookStep, unknown>(hooks, body, clock, trace, (step) => {
    switch (step.type) {
      case 'pick':
        return (value) => {
          const picked = getAt(value, segments(step.path));
          return picked === MISSING
            ? { value, changed: false, note: `${step.path} not found; kept everything` }
            : { value: picked, changed: true, note: `kept ${step.path}` };
        };
      case 'omit':
        return (value) => {
          let removed = 0;
          let next = value;
          for (const path of step.paths) {
            next = updateAt(next, segments(path), (cur) => {
              if (cur === MISSING) return MISSING;
              removed++;
              return DELETE;
            });
          }
          return {
            value: next,
            changed: removed > 0,
            note: removed ? `removed ${removed}` : 'nothing to remove',
          };
        };
      case 'rename':
        return (value) => {
          const segs = segments(step.path);
          const last = segs[segs.length - 1] as { kind: 'key'; key: string };
          let renamed = 0;
          const next = updateAt(value, segs.slice(0, -1), (parent) => {
            if (
              !isRecord(parent) ||
              !Object.prototype.hasOwnProperty.call(parent, last.key)
            ) {
              return parent;
            }
            renamed++;
            return Object.fromEntries(
              Object.entries(parent)
                .filter(([k]) => k !== step.to || k === last.key)
                .map(([k, v]) => [k === last.key ? step.to : k, v]),
            );
          });
          return {
            value: next,
            changed: renamed > 0,
            note: renamed ? `renamed ${renamed}` : `${step.path} not found`,
          };
        };
      case 'limit_array':
        return (value) => {
          let cut = 0;
          const next = updateAt(value, segments(step.path), (cur) => {
            if (!Array.isArray(cur) || cur.length <= step.max) return cur;
            cut++;
            return cur.slice(0, step.max);
          });
          return {
            value: next,
            changed: cut > 0,
            note: cut ? `limited to ${step.max}` : 'already short',
          };
        };
      case 'map_array':
        return (value) => {
          const fields = step.fields.map((f) => segments(f));
          let mapped = 0;
          const next = updateAt(value, segments(step.path), (cur) => {
            if (!Array.isArray(cur)) return cur;
            mapped++;
            return cur.map((item) =>
              isRecord(item) ? projectFields(item, fields) : item,
            );
          });
          return {
            value: next,
            changed: mapped > 0,
            note: mapped ? `kept ${step.fields.join(', ')}` : 'no list there',
          };
        };
      default:
        return undefined;
    }
  });
}

// --- ERROR --------------------------------------------------------------------

export interface ErrorContext {
  code: 'UPSTREAM_HTTP_ERROR' | 'UPSTREAM_TIMEOUT' | 'UPSTREAM_UNREACHABLE' | string;
  status?: number;
  /** The upstream error body, already redacted. */
  body?: unknown;
}

const MAX_TEMPLATE_VALUE = 200;
const MAX_RENDERED = 1_000;

function cleanValue(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let out = '';
  let n = 0;
  for (const ch of text ?? '') {
    if (n >= MAX_TEMPLATE_VALUE) {
      out += '…';
      break;
    }
    const code = ch.codePointAt(0)!;
    out += code < 32 || code === 127 ? ' ' : ch;
    n++;
  }
  return out;
}

/**
 * `{status}`, `{code}` and `{body.<path>}`; anything else stays literal.
 * One pass over the template, no regex. With `withBody: false`, body
 * placeholders stay literal (the stored message never holds body values).
 */
export function renderTemplate(
  template: string,
  ctx: ErrorContext,
  withBody: boolean,
): string {
  let out = '';
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open === -1) {
      out += template.slice(i);
      break;
    }
    out += template.slice(i, open);
    const close = template.indexOf('}', open + 1);
    if (close === -1) {
      out += template.slice(open);
      break;
    }
    const name = template.slice(open + 1, close);
    const literal = template.slice(open, close + 1);
    let value: string | undefined;
    if (name === 'status') value = ctx.status === undefined ? '' : String(ctx.status);
    else if (name === 'code') value = ctx.code;
    else if (name.startsWith('body.') && withBody) {
      const parsed = parsePath(name.slice(5));
      if (parsed.ok && parsed.segments.every((s) => s.kind !== 'all')) {
        const found = getAt(ctx.body, parsed.segments);
        value = found === MISSING ? '' : cleanValue(found);
      }
    }
    out += value ?? literal;
    i = close + 1;
  }
  return Array.from(out).length > MAX_RENDERED
    ? `${Array.from(out).slice(0, MAX_RENDERED).join('')}…`
    : out;
}

function matches(
  step: Extract<ErrorHookStep, { type: 'map_error' }>,
  ctx: ErrorContext,
): boolean {
  const m = step.match;
  if (m.kind === 'timeout') return ctx.code === 'UPSTREAM_TIMEOUT';
  if (m.kind === 'unreachable') return ctx.code === 'UPSTREAM_UNREACHABLE';
  return (
    ctx.code === 'UPSTREAM_HTTP_ERROR' &&
    ctx.status !== undefined &&
    ctx.status >= m.min &&
    ctx.status <= m.max
  );
}

/**
 * The first matching `map_error` in order, rendered for the agent and for
 * storage. Over budget, the original error stands (traced).
 */
export function mapErrorMessage(
  hooks: readonly ReadyHook[],
  ctx: ErrorContext,
  clock: HookClock,
  trace: TraceRow[] = [],
): { message: string; stored: string; hook: string } | undefined {
  return clock.run(() => mapFirst(hooks, ctx, clock, trace));
}

function mapFirst(
  hooks: readonly ReadyHook[],
  ctx: ErrorContext,
  clock: HookClock,
  trace: TraceRow[],
): { message: string; stored: string; hook: string } | undefined {
  try {
    for (const hook of hooks) {
      for (const [index, step] of hook.steps.entries()) {
        if (step.type !== 'map_error') continue;
        clock.check(hook.name);
        if (!matches(step, ctx)) {
          trace.push({
            hook: hook.name,
            step: index,
            type: step.type,
            outcome: 'noop',
            note: 'doesn’t match',
          });
          continue;
        }
        trace.push({
          hook: hook.name,
          step: index,
          type: step.type,
          outcome: 'applied',
          note: 'message rewritten',
        });
        return {
          message: renderTemplate(step.message, ctx, true),
          stored: renderTemplate(step.message, ctx, false),
          hook: hook.name,
        };
      }
    }
  } catch (error) {
    if (error instanceof HookFailure && error.code === 'HOOK_TIMEOUT') {
      trace.push({
        step: -1,
        type: 'map_error',
        outcome: 'skipped',
        note: 'over the time budget; original error kept',
      });
      return undefined;
    }
    throw error;
  }
  return undefined;
}

export interface RetryPolicy {
  maxRetries: 1 | 2;
  statuses: number[];
}

/** The last `retry` step in order wins; only for idempotent tools. */
export function retryPolicy(
  hooks: readonly ReadyHook[],
  idempotent: boolean,
  trace: TraceRow[] = [],
): RetryPolicy | undefined {
  let policy: RetryPolicy | undefined;
  for (const hook of hooks) {
    for (const [index, step] of hook.steps.entries()) {
      if (step.type !== 'retry') continue;
      if (!idempotent) {
        trace.push({
          hook: hook.name,
          step: index,
          type: step.type,
          outcome: 'skipped',
          note: 'the tool isn’t idempotent',
        });
        continue;
      }
      policy = { maxRetries: step.maxRetries, statuses: step.statuses ?? [] };
      trace.push({
        hook: hook.name,
        step: index,
        type: step.type,
        outcome: 'applied',
        note: `up to ${step.maxRetries} retries`,
      });
    }
  }
  return policy;
}

/** How hooked JSON output is shaped for MCP `structuredContent`. */
export function wrapHookedOutput(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  return Array.isArray(value) ? { items: value } : { result: value };
}
