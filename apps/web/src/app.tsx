import { QueryClientProvider } from '@tanstack/react-query';
import { Activity, KeyRound } from 'lucide-react';
import { useState } from 'react';
import {
  createBrowserRouter,
  Navigate,
  RouterProvider,
  type RouteObject,
} from 'react-router-dom';
import { Toaster } from 'sonner';
import { ErrorBoundary } from '@/components/error-boundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthProvider } from '@/features/auth/auth-context';
import { LoginPage } from '@/features/auth/login-page';
import { ProtectedRoute } from '@/features/auth/protected-route';
import { ProjectLayout } from '@/features/projects/project-layout';
import { ProjectOverviewPage } from '@/features/projects/project-overview-page';
import { ProjectSettingsPage } from '@/features/projects/project-settings-page';
import { ProjectsPage } from '@/features/projects/projects-page';
import { TrashPage } from '@/features/projects/trash-page';
import { AppShell } from '@/features/shell/app-shell';
import { ComingSoonPage } from '@/features/shell/coming-soon-page';
import { ImportPage } from '@/features/import/import-page';
import { OperationsPage } from '@/features/operations/operations-page';
import {
  EditManualDefinition,
  NewManualToolPage,
} from '@/features/tools/manual-tool-pages';
import { ToolDetailLayout } from '@/features/tools/tool-detail-layout';
import { ToolEdit } from '@/features/tools/tool-edit';
import { ToolOverview } from '@/features/tools/tool-overview';
import { ToolSchema } from '@/features/tools/tool-schema';
import { ToolsPage } from '@/features/tools/tools-page';
import { CredentialsPage } from '@/features/upstream-auth/credentials-page';
import { NotFoundPage } from '@/features/shell/not-found-page';
import { WorkspaceProvider } from '@/features/workspaces/workspace-context';
import { WorkspaceSettingsPage } from '@/features/workspaces/workspace-settings-page';
import { createQueryClient } from '@/lib/query-client';
import { ThemeProvider, useTheme } from '@/lib/theme';

function WorkspaceRoot() {
  return (
    <WorkspaceProvider>
      <AppShell />
    </WorkspaceProvider>
  );
}

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  {
    element: <ProtectedRoute />,
    children: [
      {
        element: <WorkspaceRoot />,
        children: [
          { index: true, element: <Navigate to="/projects" replace /> },
          { path: 'projects', element: <ProjectsPage /> },
          { path: 'projects/trash', element: <TrashPage /> },
          {
            path: 'projects/:slug',
            element: <ProjectLayout />,
            children: [
              { index: true, element: <ProjectOverviewPage /> },
              { path: 'tools', element: <ToolsPage /> },
              { path: 'tools/new', element: <NewManualToolPage /> },
              {
                path: 'tools/:toolId',
                element: <ToolDetailLayout />,
                children: [
                  { index: true, element: <ToolOverview /> },
                  { path: 'schema', element: <ToolSchema /> },
                  { path: 'edit', element: <ToolEdit /> },
                  { path: 'manual', element: <EditManualDefinition /> },
                ],
              },
              { path: 'import', element: <ImportPage /> },
              { path: 'credentials', element: <CredentialsPage /> },
              { path: 'settings', element: <ProjectSettingsPage /> },
            ],
          },
          {
            path: 'activity',
            element: (
              <ComingSoonPage
                title="Activity"
                icon={Activity}
                description="Every tool call your agents make."
                details="See each call’s status, latency and (redacted) payloads, and replay failures."
              />
            ),
          },
          {
            path: 'api-keys',
            element: (
              <ComingSoonPage
                title="API keys"
                icon={KeyRound}
                description="Keys your agents use to connect."
                details="Create scoped, expiring keys for each agent and revoke them at any time."
              />
            ),
          },
          {
            path: 'operations',
            element: <OperationsPage />,
          },
          { path: 'settings', element: <WorkspaceSettingsPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

function ThemedToaster() {
  const { resolved } = useTheme();
  return <Toaster richColors position="top-center" theme={resolved} closeButton />;
}

export function App() {
  const [queryClient] = useState(createQueryClient);
  const [router] = useState(() => createBrowserRouter(routes));
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={200}>
            <AuthProvider>
              <RouterProvider router={router} />
              <ThemedToaster />
            </AuthProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
