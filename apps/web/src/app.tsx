import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import {
  createBrowserRouter,
  RouterProvider,
  type RouteObject,
} from 'react-router-dom';
import { Toaster } from 'sonner';
import { ErrorBoundary } from '@/components/error-boundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AuthProvider } from '@/features/auth/auth-context';
import { LoginPage } from '@/features/auth/login-page';
import { AccountSecurityPage } from '@/features/members/account-security-page';
import { NotificationSettingsPage } from '@/features/notifications/notification-settings-page';
import { AuditLogPage } from '@/features/members/audit-page';
import { InvitePage } from '@/features/members/invite-page';
import { ConsentPage } from '@/features/connected-apps/consent-page';
import { MembersPage } from '@/features/members/members-page';
import { ProtectedRoute } from '@/features/auth/protected-route';
import { ProjectLayout } from '@/features/projects/project-layout';
import { ProjectOverviewPage } from '@/features/projects/project-overview-page';
import { ProjectSettingsPage } from '@/features/projects/project-settings-page';
import { ProjectsPage } from '@/features/projects/projects-page';
import { TrashPage } from '@/features/projects/trash-page';
import { AppShell } from '@/features/shell/app-shell';
import { ImportPage } from '@/features/import/import-page';
import { ActivityPage, ProjectActivityPage } from '@/features/activity/activity-page';
import { OperationsPage } from '@/features/operations/operations-page';
import {
  EditManualDefinition,
  NewManualToolPage,
} from '@/features/tools/manual-tool-pages';
import { ToolDetailLayout } from '@/features/tools/tool-detail-layout';
import { ToolEdit } from '@/features/tools/tool-edit';
import { ToolOverview } from '@/features/tools/tool-overview';
import { ToolSchema } from '@/features/tools/tool-schema';
import { ToolTryIt } from '@/features/tools/try-it';
import { ToolsPage } from '@/features/tools/tools-page';
import { ApiKeysPage } from '@/features/api-keys/api-keys-page';
import { ConnectPage, ProjectConnectPage } from '@/features/connect/connect-page';
import { DashboardPage } from '@/features/dashboard/dashboard-page';
import { SuggestionsPage } from '@/features/enrichment/suggestions-page';
import { EvalComparePage } from '@/features/evals/compare-page';
import { EvalsPage } from '@/features/evals/evals-page';
import { EvalRunPage } from '@/features/evals/run-page';
import { EvalSuiteEditorPage } from '@/features/evals/suite-editor-page';
import { EvalSuitePage } from '@/features/evals/suite-page';
import { HooksPage } from '@/features/hooks/hooks-page';
import { ProjectHooksPage } from '@/features/hooks/project-hooks-page';
import { PoliciesPage } from '@/features/policies/policies-page';
import { ProjectPoliciesPage } from '@/features/policies/project-policies-page';
import { ToolsetBuilderPage } from '@/features/toolsets/toolset-builder-page';
import { ToolsetsPage } from '@/features/toolsets/toolsets-page';
import { CredentialsPage } from '@/features/upstream-auth/credentials-page';
import { OAuthCallbackPage } from '@/features/upstream-auth/oauth-callback-page';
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
  // Outside ProtectedRoute: it keeps the token before a sign-in redirect.
  { path: '/invite', element: <InvitePage /> },
  // Supabase's OAuth server sends people here to approve an MCP client (S19);
  // outside ProtectedRoute so the request survives a sign-in redirect.
  { path: '/oauth/consent', element: <ConsentPage /> },
  {
    element: <ProtectedRoute />,
    children: [
      {
        element: <WorkspaceRoot />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'connect', element: <ConnectPage /> },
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
                  { path: 'try', element: <ToolTryIt /> },
                  { path: 'manual', element: <EditManualDefinition /> },
                ],
              },
              { path: 'suggestions', element: <SuggestionsPage /> },
              { path: 'evals', element: <EvalsPage /> },
              { path: 'evals/new', element: <EvalSuiteEditorPage /> },
              { path: 'evals/compare', element: <EvalComparePage /> },
              { path: 'evals/runs/:runId', element: <EvalRunPage /> },
              { path: 'evals/:suiteId', element: <EvalSuitePage /> },
              { path: 'evals/:suiteId/edit', element: <EvalSuiteEditorPage /> },
              { path: 'toolsets', element: <ToolsetsPage /> },
              { path: 'toolsets/new', element: <ToolsetBuilderPage /> },
              { path: 'toolsets/:toolsetSlug', element: <ToolsetBuilderPage /> },
              { path: 'policies', element: <ProjectPoliciesPage /> },
              { path: 'hooks', element: <ProjectHooksPage /> },
              { path: 'import', element: <ImportPage /> },
              { path: 'credentials', element: <CredentialsPage /> },
              { path: 'connect', element: <ProjectConnectPage /> },
              { path: 'activity', element: <ProjectActivityPage /> },
              { path: 'settings', element: <ProjectSettingsPage /> },
            ],
          },
          { path: 'activity', element: <ActivityPage /> },
          { path: 'api-keys', element: <ApiKeysPage /> },
          { path: 'policies', element: <PoliciesPage /> },
          { path: 'hooks', element: <HooksPage /> },
          {
            path: 'operations',
            element: <OperationsPage />,
          },
          { path: 'settings', element: <WorkspaceSettingsPage /> },
          { path: 'settings/members', element: <MembersPage /> },
          { path: 'settings/audit', element: <AuditLogPage /> },
          { path: 'account/security', element: <AccountSecurityPage /> },
          { path: 'account/notifications', element: <NotificationSettingsPage /> },
          // The redirect URI registered with OAuth providers (S08).
          { path: 'oauth/callback', element: <OAuthCallbackPage /> },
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
