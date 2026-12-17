import {
  type Permission,
  type Session,
  sessionSchema,
  type WorkspaceView,
} from '@specagentify/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { ErrorState } from '@/components/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/auth-context';
import { apiFetch } from '@/lib/api-client';

export const sessionQueryKey = (userId: string | undefined) =>
  ['session', userId] as const;

type WorkspaceState = {
  session: Session;
  workspaces: WorkspaceView[];
  /** The active workspace; every workspace-scoped request is sent for it. */
  workspace: WorkspaceView;
  switchWorkspace: (workspaceId: string) => void;
};

const WorkspaceContext = createContext<WorkspaceState | null>(null);

const storageKey = (userId: string) => `specagentify.workspace.${userId}`;

function readRemembered(userId: string): string | null {
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

/** Makes `workspaceId` this browser's choice for `userId` (e.g. after accepting an invite). */
export function rememberWorkspace(userId: string, workspaceId: string): void {
  remember(userId, workspaceId);
}

function remember(userId: string, workspaceId: string): void {
  try {
    localStorage.setItem(storageKey(userId), workspaceId);
  } catch {
    // Storage blocked: the server-side default (activate) still applies.
  }
}

/**
 * Loads the session (`GET /auth/me`: user + workspaces), picks the active
 * workspace (this browser's last choice → server default → personal) and
 * exposes it with the caller's permissions.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const sessionQuery = useQuery({
    queryKey: sessionQueryKey(user?.id),
    queryFn: async () => sessionSchema.parse(await apiFetch('/auth/me')),
    staleTime: 60_000,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // `?workspace=<id>` (links in alert emails) opens that workspace once.
  const [params, setParams] = useSearchParams();
  const requested = params.get('workspace');

  const session = sessionQuery.data;
  const workspace = useMemo(() => {
    if (!session) return undefined;
    const candidates = [
      requested,
      selectedId,
      readRemembered(session.user.id),
      session.defaultWorkspaceId,
    ];
    for (const id of candidates) {
      const match = session.workspaces.find((w) => w.id === id);
      if (match) return match;
    }
    return session.workspaces[0];
  }, [session, selectedId, requested]);

  const switchWorkspace = useCallback(
    (workspaceId: string) => {
      if (!session) return;
      setSelectedId(workspaceId);
      remember(session.user.id, workspaceId);
      // Cross-device default; failure only affects other devices.
      void apiFetch(`/workspaces/${workspaceId}/activate`, { method: 'POST' }).catch(
        () => {},
      );
      void queryClient.invalidateQueries({
        queryKey: sessionQueryKey(session.user.id),
      });
    },
    [session, queryClient],
  );

  useEffect(() => {
    if (!session || !requested) return;
    if (session.workspaces.some((w) => w.id === requested)) switchWorkspace(requested);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('workspace');
        return next;
      },
      { replace: true },
    );
  }, [session, requested, switchWorkspace, setParams]);

  const value = useMemo<WorkspaceState | null>(
    () =>
      session && workspace
        ? { session, workspaces: session.workspaces, workspace, switchWorkspace }
        : null,
    [session, workspace, switchWorkspace],
  );

  if (sessionQuery.isPending) {
    return (
      <div
        className="flex min-h-screen"
        aria-busy="true"
        aria-label="Loading your workspace"
      >
        <div className="hidden w-60 border-r p-4 md:block">
          <Skeleton className="h-9 w-full" />
          <div className="mt-6 space-y-2">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-7 w-full" />
            ))}
          </div>
        </div>
        <div className="flex-1 space-y-4 p-8">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }

  if (!value) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <ErrorState
          error={sessionQuery.error}
          onRetry={() => void sessionQuery.refetch()}
        />
      </div>
    );
  }

  return (
    <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceState {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspace must be used within WorkspaceProvider');
  return context;
}

/** True when the caller's role in the active workspace grants `permission`. */
export function usePermission(permission: Permission): boolean {
  return useWorkspace().workspace.permissions.includes(permission);
}

/** Test/story helper: provide a fixed workspace without fetching. */
export function StaticWorkspaceProvider({
  value,
  children,
}: {
  value: WorkspaceState;
  children: ReactNode;
}) {
  return (
    <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
  );
}
