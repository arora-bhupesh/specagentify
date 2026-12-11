import { type InviteLookup, roleLabels } from '@specagentify/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useAuth } from '@/features/auth/auth-context';
import { rememberWorkspace } from '@/features/workspaces/workspace-context';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { acceptInvite, lookupInvite } from './api';

const PENDING_INVITE_KEY = 'specagentify.pendingInvite';

/** The invite token survives a sign-in redirect in this tab only. */
export function pendingInviteToken(): string | null {
  try {
    return sessionStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

export function clearPendingInvite(): void {
  try {
    sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Moves `#token=` from the address bar into sessionStorage, once. */
function captureToken(): string | null {
  const match = /(?:^#|&)token=([A-Za-z0-9_-]{20,100})/.exec(window.location.hash);
  if (match?.[1]) {
    try {
      sessionStorage.setItem(PENDING_INVITE_KEY, match[1]);
    } catch {
      // Storage blocked: the token still works for this page view.
    }
    window.history.replaceState(null, '', window.location.pathname);
    return match[1];
  }
  return pendingInviteToken();
}

type State =
  | { status: 'loading' }
  | { status: 'ready'; invite: InviteLookup }
  | { status: 'invalid'; message: string };

export function InvitePage() {
  const { user, loading, authDisabled, signOut } = useAuth();
  const [token] = useState(captureToken);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signedIn = authDisabled || Boolean(user);

  useEffect(() => {
    if (!token || !signedIn) return;
    let cancelled = false;
    lookupInvite(token)
      .then((invite) => !cancelled && setState({ status: 'ready', invite }))
      .catch((cause: unknown) => {
        if (cancelled) return;
        if (isApiError(cause, 'INVITE_INVALID')) clearPendingInvite();
        setState({ status: 'invalid', message: describeError(cause).title });
      });
    return () => {
      cancelled = true;
    };
  }, [token, signedIn]);

  if (!token) return <Navigate to="/" replace />;
  if (!authDisabled && loading) {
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

  const accept = async () => {
    setAccepting(true);
    setError(null);
    try {
      const { workspaceId } = await acceptInvite(token);
      clearPendingInvite();
      if (user) rememberWorkspace(user.id, workspaceId);
      await queryClient.invalidateQueries({ queryKey: ['session'] });
      navigate('/', { replace: true });
    } catch (cause) {
      if (isApiError(cause, 'INVITE_INVALID')) clearPendingInvite();
      const described = describeError(cause);
      setError(
        described.description
          ? `${described.title}. ${described.description}`
          : described.title,
      );
    } finally {
      setAccepting(false);
    }
  };

  const useOtherAccount = async () => {
    // Keep the token: after signing in again this page picks it up.
    await signOut();
    navigate('/login', { replace: true });
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <h1 className="text-xl font-semibold">Workspace invitation</h1>
        </CardHeader>
        <CardContent className="space-y-4">
          {state.status === 'loading' && (
            <p role="status" className="text-muted-foreground">
              Checking your invitation…
            </p>
          )}
          {state.status === 'invalid' && (
            <>
              <p role="alert">{state.message}</p>
              <p className="text-sm text-muted-foreground">
                Invite links work once and expire after 7 days. Ask for a new one.
              </p>
              <Button
                variant="outline"
                onClick={() => navigate('/', { replace: true })}
              >
                Go to SpecAgentify
              </Button>
            </>
          )}
          {state.status === 'ready' && (
            <>
              <p>
                {state.invite.invitedBy ?? 'Someone'} invited you to join{' '}
                <strong>{state.invite.workspaceName}</strong> as{' '}
                <strong>{roleLabels[state.invite.role]}</strong>.
              </p>
              {state.invite.emailMatches ? (
                <Button onClick={() => void accept()} disabled={accepting}>
                  {accepting ? 'Joining…' : `Join ${state.invite.workspaceName}`}
                </Button>
              ) : (
                <div className="space-y-3">
                  <p role="alert" className="text-sm">
                    This invite is for {state.invite.emailMasked}, but you’re signed in
                    as {user?.email ?? 'another account'}.
                  </p>
                  {!authDisabled && (
                    <Button variant="outline" onClick={() => void useOtherAccount()}>
                      Sign in with {state.invite.emailMasked}
                    </Button>
                  )}
                </div>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
