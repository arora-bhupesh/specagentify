import type { ActivityItem } from '@specagentify/shared';

/** Spreadsheet formula triggers (CSV injection) at the start of a cell. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** One RFC 4180 cell; strings that could start a formula get a `'` prefix. */
export function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  if (typeof value !== 'string') return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const CSV_COLUMNS = [
  'time',
  'project',
  'tool',
  'caller',
  'api_key',
  'environment',
  'ok',
  'http_status',
  'duration_ms',
  'upstream_ms',
  'error_code',
  'error_message',
  'request_id',
  'id',
] as const;

export function csvHeader(): string {
  return `${CSV_COLUMNS.join(',')}\r\n`;
}

export function csvRow(item: ActivityItem): string {
  const cells: Array<string | number | boolean | null> = [
    item.createdAt,
    item.project.slug,
    item.toolName,
    item.caller,
    item.apiKey ? (item.apiKey.name ?? item.apiKey.id) : null,
    item.environmentName,
    item.ok,
    item.httpStatus,
    item.durationMs,
    item.upstreamMs,
    item.errorCode,
    item.errorMessage,
    item.requestId,
    item.id,
  ];
  return `${cells.map(csvCell).join(',')}\r\n`;
}
