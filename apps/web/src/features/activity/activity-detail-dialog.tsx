import {
  type ActivityDetail,
  type ExecutionErrorCode,
  executionErrorCatalogue,
} from '@specagentify/shared';
import { Play } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Can } from '@/components/can';
import { CopyButton } from '@/components/copy-button';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime, formatDuration } from '@/lib/format';
import { useActivityDetail } from './api';
import { ActivityStatusBadge, callerLabel } from './activity-status';
import { fixLinkFor } from './error-fix';

/** What a redacted value looks like after storage. */
export const MASK = '•••';

/**
 * Logged arguments ready to run again: top-level arguments that contain a
 * redacted value (even partly, like `Bearer •••`) are dropped and named, so
 * the person re-enters them.
 */
export function replayArgs(input: unknown): {
  args: Record<string, unknown>;
  masked: string[];
} | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const kept: Array<[string, unknown]> = [];
  const masked: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (JSON.stringify(value)?.includes(MASK)) masked.push(key);
    else kept.push([key, value]);
  }
  return { args: Object.fromEntries(kept), masked };
}

export type ReplayState = {
  replay: { args: Record<string, unknown>; masked: string[] };
};

export function ActivityDetailDialog({
  id,
  onClose,
}: {
  id: string | null;
  onClose: () => void;
}) {
  const detail = useActivityDetail(id);
  const data = detail.data;
  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-all font-mono text-base">
            {data?.toolName ?? 'Tool call'}
          </DialogTitle>
          <DialogDescription>
            {data
              ? `${formatDateTime(data.createdAt)} · ${data.project.name}`
              : 'Details of one tool call.'}
          </DialogDescription>
        </DialogHeader>
        {detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        ) : !data ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading tool call">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <DetailBody detail={data} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function DetailBody({ detail }: { detail: ActivityDetail }) {
  const navigate = useNavigate();
  const fix = detail.ok
    ? null
    : fixLinkFor(detail.errorCode, detail.project.slug, detail.toolId);
  const hint =
    detail.errorCode && detail.errorCode in executionErrorCatalogue
      ? executionErrorCatalogue[detail.errorCode as ExecutionErrorCode].hint
      : null;
  const replay =
    detail.payloads === 'shown' && !detail.inputTruncated && detail.toolId
      ? replayArgs(detail.input)
      : null;

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <ActivityStatusBadge ok={detail.ok} code={detail.errorCode} />
        {detail.httpStatus !== null && (
          <span className="text-muted-foreground">HTTP {detail.httpStatus}</span>
        )}
        <span className="tabular-nums text-muted-foreground">
          {formatDuration(detail.durationMs)}
          {detail.upstreamMs !== null && ` (API ${formatDuration(detail.upstreamMs)})`}
        </span>
      </div>

      {!detail.ok && (
        <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="font-medium">
            {detail.errorCode ? `${detail.errorCode}: ` : ''}
            {detail.errorMessage ?? 'The call failed'}
          </p>
          {hint && <p className="text-muted-foreground">{hint}</p>}
          {fix && (
            <Button size="sm" variant="outline" asChild>
              <Link to={fix.to}>{fix.label}</Link>
            </Button>
          )}
        </div>
      )}

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Project</dt>
        <dd>
          <Link to={`/projects/${detail.project.slug}`} className="hover:underline">
            {detail.project.name}
          </Link>
        </dd>
        <dt className="text-muted-foreground">Caller</dt>
        <dd>{callerLabel(detail)}</dd>
        {detail.environmentName && (
          <>
            <dt className="text-muted-foreground">Environment</dt>
            <dd>{detail.environmentName}</dd>
          </>
        )}
        {detail.requestId && (
          <>
            <dt className="text-muted-foreground">Request id</dt>
            <dd className="flex min-w-0 items-center gap-1">
              <code className="truncate text-xs">{detail.requestId}</code>
              <CopyButton value={detail.requestId} label="Copy request id" />
            </dd>
          </>
        )}
        {detail.appliedHooks.length > 0 && (
          <>
            <dt className="text-muted-foreground">Hooks</dt>
            <dd>{detail.appliedHooks.join(', ')}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Call id</dt>
        <dd className="min-w-0">
          <code className="break-all text-xs">{detail.id}</code>
        </dd>
      </dl>

      <Payloads detail={detail} />

      {detail.toolId && (
        <div className="flex flex-wrap items-center gap-2">
          <Can permission="tools:write">
            <Button
              size="sm"
              disabled={!replay}
              onClick={() =>
                replay &&
                navigate(
                  `/projects/${detail.project.slug}/tools/${detail.toolId}/try`,
                  {
                    state: { replay } satisfies ReplayState,
                  },
                )
              }
            >
              <Play aria-hidden="true" />
              Replay in Try it
            </Button>
          </Can>
          <Button size="sm" variant="outline" asChild>
            <Link to={`/projects/${detail.project.slug}/tools/${detail.toolId}`}>
              Open tool
            </Link>
          </Button>
          {!replay && detail.payloads === 'shown' && (
            <span className="text-xs text-muted-foreground">
              The arguments were cut short, so the call can’t be replayed.
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Payloads({ detail }: { detail: ActivityDetail }) {
  if (detail.payloads === 'hidden') {
    return (
      <p className="text-sm text-muted-foreground">
        Your role can see call details but not their arguments and results.
      </p>
    );
  }
  if (detail.payloads === 'not-logged') {
    return (
      <p className="text-sm text-muted-foreground">
        This call’s arguments and results weren’t stored. Turn on payload logging in the{' '}
        <Link to={`/projects/${detail.project.slug}/settings`} className="underline">
          project settings
        </Link>{' '}
        to keep them for future calls.
      </p>
    );
  }
  if (detail.payloads === 'unavailable') {
    return (
      <p className="text-sm text-muted-foreground">
        The arguments and results are stored encrypted and can’t be decrypted right now.
        An encryption key may be missing.
      </p>
    );
  }
  return (
    <div className="grid min-w-0 gap-4">
      <JsonBlock
        title="Arguments"
        value={detail.input}
        truncated={detail.inputTruncated}
      />
      <JsonBlock
        title="Result"
        value={detail.output}
        truncated={detail.outputTruncated}
      />
      <p className="text-xs text-muted-foreground">
        Secrets and personal data are replaced with {MASK} before anything is stored.
      </p>
    </div>
  );
}

function JsonBlock({
  title,
  value,
  truncated,
}: {
  title: string;
  value: unknown;
  truncated: boolean;
}) {
  const text =
    typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2);
  return (
    <section aria-label={title} className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <CopyButton value={text} label={`Copy ${title.toLowerCase()}`} />
      </div>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
        {text}
      </pre>
      {truncated && (
        <p className="text-xs text-muted-foreground">
          Cut short: larger than the project’s payload limit.
        </p>
      )}
    </section>
  );
}
