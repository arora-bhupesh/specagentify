import { type OAuthCompleteResult, oauthCompleteSchema } from '@specagentify/shared';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { completeOAuth } from './api';

/** States already posted: a code is single-use, so never send it twice. */
const handled = new Set<string>();

function announce(result: OAuthCompleteResult) {
  if (result.status === 'CONNECTED' && result.error) {
    toast.info('Sign-in cancelled', {
      description: 'The existing connection still works.',
    });
  } else if (result.status === 'CONNECTED') {
    toast.success('Connected');
  } else {
    toast.error('Couldn’t connect', { description: result.error ?? undefined });
  }
}

/**
 * Where the provider sends the browser after sign-in (the registered
 * redirect URI). Posts the code once, then returns to the credential.
 */
export function OAuthCallbackPage() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const { switchWorkspace } = useWorkspace();
  // Read once: the effect clears the address bar.
  const [params] = useState(() => new URLSearchParams(search));
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    // Keep the code out of history and of anything that reads the URL later.
    window.history.replaceState(window.history.state, '', window.location.pathname);
    const state = params.get('state') ?? '';
    if (handled.has(state)) return;
    handled.add(state);
    const code = params.get('code');
    const error = params.get('error');
    const parsed = oauthCompleteSchema.safeParse(
      code
        ? { state, code }
        : {
            state,
            error: error ?? '',
            ...(params.get('error_description')
              ? { errorDescription: params.get('error_description')!.slice(0, 500) }
              : {}),
          },
    );
    if (!parsed.success) {
      setFailure('This sign-in link is incomplete. Start again from the credential.');
      return;
    }
    completeOAuth(parsed.data).then(
      (result) => {
        switchWorkspace(result.workspaceId);
        announce(result);
        void navigate(
          `/projects/${encodeURIComponent(result.projectSlug)}/credentials`,
          {
            replace: true,
          },
        );
      },
      (err: unknown) => {
        const described = describeError(err);
        setFailure(described.description || described.title);
      },
    );
  }, [params, navigate, switchWorkspace]);

  return (
    <div className="mx-auto max-w-md space-y-4 py-16 text-center">
      {failure ? (
        <>
          <h1 className="text-lg font-semibold">Sign-in didn’t finish</h1>
          <p role="alert" className="text-sm text-muted-foreground">
            {failure}
          </p>
          <Button asChild variant="outline">
            <Link to="/projects">Back to projects</Link>
          </Button>
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Finishing sign-in…
        </p>
      )}
    </div>
  );
}
