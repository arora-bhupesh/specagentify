import type { Factor } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { SignedInAppsCard } from '@/features/connected-apps/signed-in-apps-card';
import { sessionQueryKey, useWorkspace } from '@/features/workspaces/workspace-context';
import { formatDateTime, formatRelative } from '@/lib/format';
import { getSupabaseClient } from '@/lib/supabase';
import { useSecurityEvents } from './api';

const mfaKey = ['account', 'mfa'] as const;

type Enrolment = { factorId: string; qrCode: string; secret: string };

/** Supabase errors carry a message meant for people; fall back to a generic one. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Something went wrong';
}

function useMfaState() {
  const supabase = getSupabaseClient();
  return useQuery({
    queryKey: mfaKey,
    enabled: supabase !== null,
    queryFn: async () => {
      const [factors, level] = await Promise.all([
        supabase!.auth.mfa.listFactors(),
        supabase!.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (factors.error) throw factors.error;
      if (level.error) throw level.error;
      return {
        verified: factors.data.totp.filter((f: Factor) => f.status === 'verified'),
        currentLevel: level.data.currentLevel,
      };
    },
  });
}

export function AccountSecurityPage() {
  const supabase = getSupabaseClient();
  return (
    <div className="space-y-6">
      <PageHeader
        title="Account security"
        description="Two-factor authentication, your sessions and your recent security activity."
      />
      <div className="max-w-3xl space-y-6">
        {supabase ? (
          <>
            <TwoFactorCard />
            <SessionsCard />
            <SignedInAppsCard />
          </>
        ) : (
          <Card>
            <CardContent className="pt-6 text-sm text-muted-foreground">
              Two-factor authentication and sessions aren’t available with
              authentication disabled (local development).
            </CardContent>
          </Card>
        )}
        <RecentActivityCard />
      </div>
    </div>
  );
}

function TwoFactorCard() {
  const supabase = getSupabaseClient()!;
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const mfa = useMfaState();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Factor | null>(null);
  const codeId = useId();

  const refresh = async () => {
    // A verified challenge upgrades the session to aal2; make sure the
    // access token the API sees is the new one, then reload the session.
    await supabase.auth.refreshSession();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: mfaKey }),
      queryClient.invalidateQueries({ queryKey: sessionQueryKey(session.user.id) }),
    ]);
  };

  const startEnrolment = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data, error: cause } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
      });
      if (cause) throw cause;
      setEnrolment({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setVerifying(data.id);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!verifying) return;
    setBusy(true);
    setError(null);
    try {
      const { error: cause } = await supabase.auth.mfa.challengeAndVerify({
        factorId: verifying,
        code: code.trim(),
      });
      if (cause) throw cause;
      setEnrolment(null);
      setVerifying(null);
      setCode('');
      await refresh();
      toast.success('Two-factor authentication verified');
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    const { error: cause } = await supabase.auth.mfa.unenroll({
      factorId: removing.id,
    });
    if (cause) {
      toast.error('Couldn’t remove the authenticator', {
        description: messageOf(cause),
      });
      return;
    }
    setRemoving(null);
    await refresh();
    toast.success('Authenticator removed');
  };

  const verified = mfa.data?.verified ?? [];
  const strong = mfa.data?.currentLevel === 'aal2';

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2 text-base">
          <ShieldCheck aria-hidden /> Two-factor authentication
          {strong && <Badge variant="secondary">Verified this session</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {mfa.isPending ? (
          <div role="status" aria-label="Loading two-factor status">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : mfa.isError ? (
          <ErrorState error={mfa.error} onRetry={() => void mfa.refetch()} />
        ) : verifying ? (
          <div className="space-y-3">
            {enrolment && (
              <>
                <p>
                  Scan this code with your authenticator app, then enter the 6-digit
                  code.
                </p>
                <img
                  src={enrolment.qrCode}
                  alt="QR code for your authenticator app"
                  className="h-44 w-44 rounded bg-white p-2"
                />
                <p className="text-muted-foreground">
                  Can’t scan? Enter this key:{' '}
                  <code className="break-all">{enrolment.secret}</code>
                </p>
              </>
            )}
            {!enrolment && <p>Enter the 6-digit code from your authenticator app.</p>}
            <div className="max-w-48 space-y-2">
              <Label htmlFor={codeId}>Code</Label>
              <Input
                id={codeId}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <Button
                onClick={() => void verify()}
                disabled={busy || code.trim().length !== 6}
              >
                {busy ? 'Verifying…' : 'Verify'}
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setVerifying(null);
                  setEnrolment(null);
                  setCode('');
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : verified.length === 0 ? (
          <>
            <p>
              Add an authenticator app (such as 1Password, Authy or Google
              Authenticator) so a stolen password isn’t enough to get in. Some
              workspaces require it.
            </p>
            <Button onClick={() => void startEnrolment()} disabled={busy}>
              Set up authenticator app
            </Button>
          </>
        ) : (
          <>
            <ul className="divide-y">
              {verified.map((factor) => (
                <li key={factor.id} className="flex items-center justify-between py-2">
                  <span>
                    {factor.friendly_name || 'Authenticator app'}
                    <span className="ml-2 text-muted-foreground">
                      added {formatRelative(factor.created_at)}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-disabled={!strong}
                    title={strong ? undefined : 'Verify this session first'}
                    onClick={() => strong && setRemoving(factor)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            {!strong && (
              <Button onClick={() => setVerifying(verified[0]!.id)}>
                Verify this session
              </Button>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </CardContent>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Remove this authenticator?"
        description="Workspaces that require two-factor authentication will block you until you set one up again."
        confirmLabel="Remove"
        destructive
        onConfirm={remove}
      />
    </Card>
  );
}

function SessionsCard() {
  const supabase = getSupabaseClient()!;
  const [busy, setBusy] = useState(false);

  const signOutOthers = async () => {
    setBusy(true);
    const { error } = await supabase.auth.signOut({ scope: 'others' });
    setBusy(false);
    if (error) {
      toast.error('Couldn’t sign out other sessions', {
        description: messageOf(error),
      });
      return;
    }
    toast.success('Signed out of other sessions', {
      description:
        'They stop working within an hour, when their current access expires.',
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Sessions
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          Signed in on a device you no longer use? Sign out everywhere except here.
          Other devices lose access when their current access expires (up to an hour).
        </p>
        <Button variant="outline" onClick={() => void signOutOthers()} disabled={busy}>
          {busy ? 'Signing out…' : 'Sign out other sessions'}
        </Button>
      </CardContent>
    </Card>
  );
}

const actionLabels: Record<string, string> = {
  'user.provisioned': 'Account created',
  'workspace.created': 'Created a workspace',
  'workspace.updated': 'Changed workspace settings',
  'workspace.deleted': 'Deleted a workspace',
  'workspace.exported': 'Exported a workspace',
  'apikey.created': 'Created an API key',
  'apikey.rotated': 'Rotated an API key',
  'apikey.revoked': 'Revoked an API key',
  'apikey.deleted': 'Deleted an API key',
  'mcp_grant.created': 'Connected an app with OAuth',
  'mcp_grant.revoked': 'Disconnected an OAuth app',
  'credential.created': 'Added a credential',
  'credential.updated': 'Changed a credential',
  'credential.deleted': 'Deleted a credential',
  'invite.created': 'Invited someone',
  'invite.accepted': 'Joined a workspace',
  'member.role_changed': 'Changed a member’s role',
  'member.removed': 'Removed a member',
  'member.left': 'Left a workspace',
  'activity.exported': 'Exported activity',
  'audit.exported': 'Exported the audit log',
};

function RecentActivityCard() {
  const events = useSecurityEvents();
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Recent security activity
        </CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        {events.isPending ? (
          <div role="status" aria-label="Loading recent activity">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : events.isError ? (
          <ErrorState error={events.error} onRetry={() => void events.refetch()} />
        ) : events.data.items.length === 0 ? (
          <p className="text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="divide-y">
            {events.data.items.map((event) => (
              <li key={event.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {actionLabels[event.action] ?? event.action}
                  {event.workspaceName && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {event.workspaceName}
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground">
                  <time
                    dateTime={event.createdAt}
                    title={formatDateTime(event.createdAt)}
                  >
                    {formatRelative(event.createdAt)}
                  </time>
                  {event.ip && ` · ${event.ip}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
