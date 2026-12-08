import {
  type AuthUser,
  type ReadinessResponse,
  authUserSchema,
  readinessResponseSchema,
} from '@specagentify/shared';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/features/auth/auth-context';
import { apiFetch } from '@/lib/api-client';

export function DashboardPage() {
  const { user, authDisabled, signOut } = useAuth();

  const meQuery = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      const data = await apiFetch<AuthUser>('/auth/me');
      return authUserSchema.parse(data);
    },
    enabled: Boolean(user),
  });

  const healthQuery = useQuery({
    queryKey: ['health', 'ready'],
    queryFn: async () => {
      const data = await apiFetch<ReadinessResponse>('/health/ready');
      return readinessResponseSchema.parse(data);
    },
    retry: false,
  });

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      {authDisabled && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          Auth disabled (local dev)
        </div>
      )}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Dashboard</CardTitle>
          {!authDisabled && (
            <Button variant="outline" onClick={() => void signOut()}>
              Sign out
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>
            <span className="text-muted-foreground">Session:</span> {user?.email ?? '—'}
          </p>
          <p>
            <span className="text-muted-foreground">API profile:</span>{' '}
            {meQuery.data?.email ?? (meQuery.isLoading ? 'Loading…' : '—')}
          </p>
          <p>
            <span className="text-muted-foreground">Health:</span>{' '}
            {healthQuery.data
              ? `${healthQuery.data.status} (db ${healthQuery.data.checks.db?.status ?? 'unknown'})`
              : healthQuery.isLoading
                ? 'Loading…'
                : 'degraded or unreachable'}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
