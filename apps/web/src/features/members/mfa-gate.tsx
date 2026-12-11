import { ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-context';
import { useWorkspace } from '@/features/workspaces/workspace-context';

/** Pages an aal1 session can still use in a workspace that requires MFA. */
const OPEN_PATHS = ['/account/security'];

/**
 * Shown instead of the page when the active workspace requires MFA and this
 * session hasn't verified a second factor (the API would answer every call
 * with MFA_REQUIRED). Skipped with auth disabled, like the API's dev bypass.
 */
export function MfaGate({ children }: { children: ReactNode }) {
  const { session, workspace, workspaces, switchWorkspace } = useWorkspace();
  const { authDisabled } = useAuth();
  const location = useLocation();
  const blocked =
    !authDisabled &&
    workspace.settings.requireMfa &&
    session.aal !== 'aal2' &&
    !OPEN_PATHS.includes(location.pathname);
  if (!blocked) return <>{children}</>;

  const other = workspaces.find((w) => w.id !== workspace.id && !w.settings.requireMfa);
  return (
    <div className="mx-auto max-w-lg space-y-4 py-12 text-center" role="alert">
      <ShieldAlert aria-hidden className="mx-auto h-10 w-10 text-warning" />
      <h1 className="text-xl font-semibold">
        {workspace.name} requires two-factor authentication
      </h1>
      <p className="text-muted-foreground">
        Set up an authenticator app, or verify the one you already use, to continue in
        this workspace.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button asChild>
          <Link to="/account/security">Set up or verify now</Link>
        </Button>
        {other && (
          <Button variant="outline" onClick={() => switchWorkspace(other.id)}>
            Switch to {other.name}
          </Button>
        )}
      </div>
    </div>
  );
}
