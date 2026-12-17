import type { ActivityItem } from '@specagentify/shared';
import { Badge } from '@/components/ui/badge';

export function ActivityStatusBadge({
  ok,
  code,
}: {
  ok: boolean;
  code: string | null;
}) {
  return ok ? (
    <Badge variant="success">OK</Badge>
  ) : (
    <Badge variant="destructive">{code ?? 'Error'}</Badge>
  );
}

/** "MCP · <key name>", "Console" or "Evaluation". */
export function callerLabel(item: Pick<ActivityItem, 'caller' | 'apiKey'>): string {
  if (item.caller === 'CONSOLE') return 'Console (Try it)';
  if (item.caller === 'EVAL') return 'Evaluation';
  const key = item.apiKey?.name ?? (item.apiKey ? 'deleted key' : null);
  return key ? `MCP · ${key}` : 'MCP';
}
