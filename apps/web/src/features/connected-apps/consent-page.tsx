import {
  mcpGrantAccessLabels,
  type McpGrantAccess,
  pageSchema,
  projectSchema,
  sessionSchema,
  toolsetSchema,
  type WorkspaceView,
} from '@specagentify/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/features/auth/auth-context';
import { sessionQueryKey } from '@/features/workspaces/workspace-context';
import { apiFetch } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { getSupabaseClient } from '@/lib/supabase';
import { createMcpGrant, deleteMcpGrant } from './api';

const PENDING_CONSENT_KEY = 'specagentify.pendingConsent';
const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{8,200}$/;

/** The authorization id survives a sign-in redirect in this tab only. */
export function pendingConsentId(): string | null {
  try {
    return sessionStorage.getItem(PENDING_CONSENT_KEY);
  } catch {
    return null;
  }
}

function clearPendingConsent(): void {
  try {
    sessionStorage.removeItem(PENDING_CONSENT_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

function captureAuthorizationId(): string | null {
  const id = new URLSearchParams(window.location.search).get('authorization_id');
  if (id && AUTHORIZATION_ID.test(id)) {
    try {
      sessionStorage.setItem(PENDING_CONSENT_KEY, id);
    } catch {
      // Storage blocked: the id still works for this page view.
    }
    return id;
  }
  return pendingConsentId();
}

/** Leaves the app (a seam for tests: jsdom can't navigate). */
export const browser = {
  assign: (url: string) => window.location.assign(url),
};

const BLOCKED_SCHEMES = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'file:',
  'blob:',
]);

/**
 * Where we may send the browser back to the app. The URL comes from the
 * client's (possibly dynamic) registration, so script-running schemes are
 * refused; custom schemes (`cursor://`, `vscode://`) are how native apps
 * receive the code and stay allowed.
 */
export function safeRedirect(raw: string): string | null {
  try {
    const url = new URL(raw);
    return BLOCKED_SCHEMES.has(url.protocol) ? null : url.href;
  } catch {
    return null;
  }
}

/** How the "you'll be sent back to" line names the destination. */
function destination(raw: string): { label: string; insecure: boolean } {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:') return { label: url.host, insecure: false };
    if (url.protocol === 'http:') {
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      return { label: url.host, insecure: !local };
    }
    return { label: `${url.protocol}//… (an app on this computer)`, insecure: false };
  } catch {
    return { label: raw, insecure: true };
  }
}

function httpHost(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.host : null;
  } catch {
    return null;
  }
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';

type Details = {
  authorization_id: string;
  redirect_uri: string;
  client: { id: string; name: string; uri: string };
  user: { email: string };
};

/** Why a workspace can't be chosen, or null when it can. */
function blockedReason(workspace: WorkspaceView, aal: string | null): string | null {
  if (!workspace.permissions.includes('apikeys:manage:own')) {
    return 'your role can’t connect apps';
  }
  if (workspace.settings.requireMfa && aal !== 'aal2') {
    return 'requires a two-factor sign-in';
  }
  return null;
}

/**
 * OAuth consent for MCP clients (S19). Supabase's OAuth server sends the
 * person here with `authorization_id`; they choose what the app may reach,
 * we record that as a grant, then Supabase issues the code.
 */
export function ConsentPage() {
  const { user, loading, authDisabled } = useAuth();
  const [authorizationId] = useState(captureAuthorizationId);
  const supabase = getSupabaseClient();
  const signedIn = Boolean(user);

  if (!authorizationId) return <Navigate to="/" replace />;
  if (authDisabled || !supabase) {
    return (
      <Frame title="Sign-in for apps isn’t available">
        <p>
          Connecting apps with OAuth needs Supabase Auth with its OAuth server, which
          isn’t configured here. Use an API key instead.
        </p>
      </Frame>
    );
  }
  if (loading) {
    return (
      <div
        role="status"
        className="flex min-h-screen items-center justify-center text-muted-foreground"
      >
        Loading…
      </div>
    );
  }
  if (!signedIn) return <Navigate to="/login" replace />;
  return <ConsentForm authorizationId={authorizationId} userId={user!.id} />;
}

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <h1 className="text-xl font-semibold">{title}</h1>
        </CardHeader>
        <CardContent className="space-y-4">{children}</CardContent>
      </Card>
    </div>
  );
}

function ConsentForm({
  authorizationId,
  userId,
}: {
  authorizationId: string;
  userId: string;
}) {
  const supabase = getSupabaseClient()!;
  const ids = { ws: useId(), project: useId(), toolset: useId() };
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [toolsetId, setToolsetId] = useState('');
  const [access, setAccess] = useState<McpGrantAccess>('read');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = (raw: string) => {
    const target = safeRedirect(raw);
    if (!target) {
      setError('The app gave an address we won’t open. Nothing was shared with it.');
      return;
    }
    clearPendingConsent();
    browser.assign(target);
  };

  const details = useQuery({
    queryKey: ['oauth-consent', authorizationId],
    retry: false,
    staleTime: Infinity,
    queryFn: async () => {
      const { data, error: failure } =
        await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
      if (failure) throw failure;
      return data;
    },
  });
  const session = useQuery({
    queryKey: sessionQueryKey(userId),
    queryFn: async () => sessionSchema.parse(await apiFetch('/auth/me')),
  });

  const workspaces = session.data?.workspaces ?? [];
  const aal = session.data?.aal ?? null;
  const firstEligible = workspaces.find((w) => blockedReason(w, aal) === null);
  const chosenWorkspace =
    workspaces.find((w) => w.id === workspaceId && blockedReason(w, aal) === null) ??
    firstEligible;

  const projects = useQuery({
    queryKey: ['oauth-consent', 'projects', chosenWorkspace?.id],
    enabled: chosenWorkspace !== undefined,
    queryFn: async ({ signal }) =>
      pageSchema(projectSchema).parse(
        await apiFetch('/projects?limit=100', {
          workspaceId: chosenWorkspace!.id,
          signal,
        }),
      ).items,
  });
  const chosenProject =
    projects.data?.find((p) => p.id === projectId) ?? projects.data?.[0];
  const toolsets = useQuery({
    queryKey: ['oauth-consent', 'toolsets', chosenWorkspace?.id, chosenProject?.slug],
    enabled: chosenProject !== undefined,
    queryFn: async ({ signal }) =>
      z.array(toolsetSchema).parse(
        await apiFetch(
          `/projects/${encodeURIComponent(chosenProject!.slug)}/toolsets`,
          {
            workspaceId: chosenWorkspace!.id,
            signal,
          },
        ),
      ),
  });

  // Already approved for this account: Supabase hands back the app's code at once.
  const alreadyApproved =
    details.data && !('authorization_id' in details.data)
      ? details.data.redirect_url
      : null;
  useEffect(() => {
    if (alreadyApproved) go(alreadyApproved);
    // A dead request must not bring every later sign-in back here.
    if (details.isError) clearPendingConsent();
  }, [alreadyApproved, details.isError]);

  if (details.isPending || session.isPending) {
    return (
      <Frame title="Connect an app">
        <p role="status" className="text-muted-foreground">
          Checking the sign-in request…
        </p>
      </Frame>
    );
  }
  if (details.isError || session.isError) {
    return (
      <Frame title="This sign-in request can’t be used">
        <p role="alert">
          It may have expired or already been used. Start connecting again from the app.
        </p>
      </Frame>
    );
  }
  const data = details.data;
  if (!('authorization_id' in data)) {
    return (
      <Frame title="Connect an app">
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p role="status">Returning to the app…</p>
        )}
      </Frame>
    );
  }
  const request = data as Details;
  const clientName = request.client.name || 'An app';
  const site = httpHost(request.client.uri);
  const back = destination(request.redirect_uri);

  const approve = async () => {
    if (!chosenWorkspace || !chosenProject) return;
    setBusy(true);
    setError(null);
    let grantId: string | null = null;
    try {
      const grant = await createMcpGrant(chosenWorkspace.id, {
        clientId: request.client.id,
        clientName: clientName,
        projectId: chosenProject.id,
        toolsetId: toolsetId || null,
        access,
      });
      grantId = grant.id;
      const { data: approved, error: failure } =
        await supabase.auth.oauth.approveAuthorization(authorizationId, {
          skipBrowserRedirect: true,
        });
      if (failure) throw failure;
      go(approved.redirect_url);
    } catch (cause) {
      if (grantId)
        await deleteMcpGrant(chosenWorkspace.id, grantId).catch(() => undefined);
      const described = describeError(cause);
      setError(
        described.description
          ? `${described.title}. ${described.description}`
          : described.title,
      );
    } finally {
      setBusy(false);
    }
  };

  const deny = async () => {
    setBusy(true);
    setError(null);
    const { data: denied, error: failure } =
      await supabase.auth.oauth.denyAuthorization(authorizationId, {
        skipBrowserRedirect: true,
      });
    setBusy(false);
    if (failure) {
      setError('Couldn’t tell the app you declined. You can close this tab.');
      return;
    }
    go(denied.redirect_url);
  };

  const noEligible = firstEligible === undefined;
  return (
    <Frame title={`Connect ${clientName}`}>
      <p>
        <strong>{clientName}</strong>
        {site ? ` (${site})` : ''} wants to use your SpecAgentify tools as{' '}
        <strong>{request.user.email}</strong>.
      </p>
      <p className="text-sm text-muted-foreground">
        You’ll be sent back to <strong>{back.label}</strong>.
      </p>
      {back.insecure && (
        <p role="alert" className="text-sm text-destructive">
          That address isn’t secure (no HTTPS). Only continue if you trust this app.
        </p>
      )}

      <div className="space-y-2">
        <Label htmlFor={ids.ws}>Workspace</Label>
        <select
          id={ids.ws}
          className={selectClass}
          value={chosenWorkspace?.id ?? ''}
          onChange={(e) => {
            setWorkspaceId(e.target.value);
            setProjectId(null);
            setToolsetId('');
          }}
        >
          {workspaces.map((w) => {
            const reason = blockedReason(w, aal);
            return (
              <option key={w.id} value={w.id} disabled={reason !== null}>
                {w.name}
                {reason ? ` (${reason})` : ''}
              </option>
            );
          })}
        </select>
      </div>

      {noEligible ? (
        <p role="alert" className="text-sm">
          None of your workspaces lets you connect apps. Ask an owner or admin, or sign
          in with your second factor if a workspace requires it.
        </p>
      ) : projects.isError ? (
        <p role="alert" className="text-sm">
          {describeError(projects.error).title}
        </p>
      ) : projects.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          This workspace has no projects yet. Create one first, then connect again.
        </p>
      ) : (
        <>
          <div className="space-y-2">
            <Label htmlFor={ids.project}>Project</Label>
            <select
              id={ids.project}
              className={selectClass}
              disabled={!projects.data}
              value={chosenProject?.id ?? ''}
              onChange={(e) => {
                setProjectId(e.target.value);
                setToolsetId('');
              }}
            >
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor={ids.toolset}>Tools</Label>
            <select
              id={ids.toolset}
              className={selectClass}
              value={toolsetId}
              onChange={(e) => setToolsetId(e.target.value)}
            >
              <option value="">All tools of the project</option>
              {(toolsets.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  Toolset: {t.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Connect the app to the matching MCP URL: a toolset has its own.
            </p>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Access</legend>
            {(['read', 'write'] as const).map((level) => (
              <label key={level} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="access"
                  value={level}
                  checked={access === level}
                  onChange={() => setAccess(level)}
                  className="mt-1"
                />
                <span>
                  <strong>{mcpGrantAccessLabels[level]}</strong>
                  <span className="block text-muted-foreground">
                    {level === 'read'
                      ? 'See tools and call the ones that only read data.'
                      : 'Also call tools that create, change or delete data.'}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void deny()}>
          Deny
        </Button>
        <Button
          disabled={busy || noEligible || !chosenProject}
          onClick={() => void approve()}
        >
          {busy ? 'Connecting…' : 'Allow'}
        </Button>
      </div>
    </Frame>
  );
}
