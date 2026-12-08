import type { ArgBinding, JsonSchemaObject, PaginationHint } from '../types';
import { isPlainObject } from '../util/json';

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const LIMIT = new Set([
  'limit',
  'perpage',
  'pagesize',
  'size',
  'count',
  'maxresults',
  'top',
  'take',
  'pagelimit',
]);
const OFFSET = new Set(['offset', 'skip', 'start', 'startindex']);
const PAGE = new Set(['page', 'pagenumber', 'pageindex', 'pageno']);
const CURSOR = new Set([
  'cursor',
  'after',
  'startingafter',
  'pagetoken',
  'nexttoken',
  'continuation',
  'continuationtoken',
  'marker',
  'nextcursor',
]);
const NEXT_OUTPUT = new Set([
  'next',
  'nextcursor',
  'nextpagetoken',
  'nexttoken',
  'nextpage',
  'hasmore',
  'cursor',
]);

export interface PaginationInput {
  argMap: ArgBinding[];
  mcpInputSchema: JsonSchemaObject;
  mcpOutputSchema?: JsonSchemaObject;
}

function outputHasNext(schema: JsonSchemaObject | undefined): boolean {
  if (!schema || !isPlainObject(schema.properties)) return false;
  return Object.keys(schema.properties).some((k) => NEXT_OUTPUT.has(norm(k)));
}

/**
 * Detects cursor / page / offset pagination from query parameter names and
 * response fields. Returns `undefined` when nothing paginated is found.
 */
export function detectPagination(input: PaginationInput): PaginationHint | undefined {
  const props = isPlainObject(input.mcpInputSchema.properties)
    ? input.mcpInputSchema.properties
    : {};
  const hint: PaginationHint = { style: 'unknown' };

  for (const b of input.argMap) {
    if (b.in !== 'query') continue;
    const n = norm(b.name);
    if (LIMIT.has(n) && !hint.limitParam) hint.limitParam = b.arg;
    else if (CURSOR.has(n) && !hint.cursorParam) hint.cursorParam = b.arg;
    else if (PAGE.has(n) && !hint.pageParam) hint.pageParam = b.arg;
    else if (OFFSET.has(n) && !hint.offsetParam) hint.offsetParam = b.arg;
  }

  if (hint.cursorParam) hint.style = 'cursor';
  else if (hint.pageParam) hint.style = 'page';
  else if (hint.offsetParam) hint.style = 'offset';
  else if (outputHasNext(input.mcpOutputSchema)) hint.style = 'cursor';
  else if (!hint.limitParam) return undefined;

  if (hint.limitParam) {
    const limitSchema = props[hint.limitParam];
    if (isPlainObject(limitSchema)) {
      if (typeof limitSchema.default === 'number')
        hint.defaultLimit = limitSchema.default;
      if (typeof limitSchema.maximum === 'number') hint.maxLimit = limitSchema.maximum;
    }
  }

  const next = hint.cursorParam ?? hint.pageParam ?? hint.offsetParam ?? undefined;
  hint.guidance = hint.limitParam
    ? `Use "${hint.limitParam}" to bound results${next ? ` and "${next}" to continue` : ''}.`
    : next
      ? `Use "${next}" to continue.`
      : 'Responses are paginated; follow the next-page field.';
  return hint;
}
