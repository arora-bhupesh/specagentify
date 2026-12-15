import { AppWindow } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { formatRelative } from '@/lib/format';
import { useSignedInApps, useSignOutApp } from './api';

/**
 * Apps this account signed in to through our OAuth server (S19), in any
 * workspace. Signing one out ends its sign-in, so the next connect shows the
 * consent screen again: the way back after an admin removed its access.
 * Hidden when the OAuth server isn't on (the call fails).
 */
export function SignedInAppsCard() {
  const userId = useWorkspace().session.user.id;
  const apps = useSignedInApps(userId);
  const signOut = useSignOutApp(userId);

  if (apps.isPending || apps.isError || apps.data.length === 0) return null;

  const run = async (clientId: string, name: string) => {
    try {
      await signOut.mutateAsync(clientId);
      toast.success(`${name} signed out`);
    } catch {
      toast.error(`Couldn’t sign out ${name}`);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="flex items-center gap-2 text-base">
          <AppWindow aria-hidden /> Apps signed in with your account
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          MCP clients you approved. Signing one out ends its access everywhere; connect
          it again from the app to choose what it may reach.
        </p>
        <ul className="divide-y rounded-md border">
          {apps.data.map((app) => (
            <li
              key={app.client.id}
              className="flex items-center justify-between gap-3 p-3"
            >
              <div>
                <div className="font-medium">{app.client.name || 'Unnamed app'}</div>
                <div className="text-xs text-muted-foreground">
                  Approved {formatRelative(app.granted_at)}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={signOut.isPending}
                onClick={() => void run(app.client.id, app.client.name || 'the app')}
              >
                Sign out<span className="sr-only"> {app.client.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
