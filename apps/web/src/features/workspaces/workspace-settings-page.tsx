import { zodResolver } from '@hookform/resolvers/zod';
import {
  permissionDeniedReason,
  roleLabels,
  workspaceNameSchema,
  type WorkspaceSettings,
  workspaceSchema,
} from '@specagentify/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ScrollText, Users } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/features/auth/auth-context';
import { providerLabel } from '@/features/enrichment/labels';
import { downloadWorkspaceExport } from '@/features/members/api';
import { apiFetch, isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useUnsavedChangesGuard } from '@/lib/unsaved-changes';
import { sessionQueryKey, usePermission, useWorkspace } from './workspace-context';

const formSchema = z.object({ name: workspaceNameSchema });

export function WorkspaceSettingsPage() {
  const { workspace, session } = useWorkspace();
  const canManage = usePermission('workspace:manage');
  const queryClient = useQueryClient();
  const nameId = useId();
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: workspace.name },
  });

  useEffect(() => {
    if (!form.formState.isDirty) form.reset({ name: workspace.name });
  }, [workspace.name, form]);

  const guard = useUnsavedChangesGuard(form.formState.isDirty);

  const rename = useMutation({
    mutationFn: async (name: string) =>
      workspaceSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}`, {
          method: 'PATCH',
          body: { version: workspace.version, name },
        }),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: sessionQueryKey(session.user.id) }),
  });

  const onSubmit = form.handleSubmit(async ({ name }) => {
    try {
      const saved = await rename.mutateAsync(name);
      form.reset({ name: saved.name });
      toast.success('Workspace renamed');
    } catch (error) {
      if (isApiError(error, 'VERSION_CONFLICT')) {
        toast.error('Someone else renamed this workspace', {
          description: 'We loaded the latest name. Apply your change again if needed.',
        });
        const current = workspaceSchema.safeParse(
          (error.body.details as { current?: unknown } | undefined)?.current,
        );
        if (current.success) form.reset({ name: current.data.name });
        return;
      }
      if (!applyServerFieldErrors(error, form.setError, { name: 'name' })) {
        const described = describeError(error);
        toast.error(described.title, { description: described.description });
      }
    }
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Workspace settings"
        description="A workspace holds projects, keys and activity, and controls who can use them."
      />
      <div className="max-w-3xl space-y-6">
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              General
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={onSubmit} noValidate>
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge variant="secondary">
                  Your role: {roleLabels[workspace.role]}
                </Badge>
                {workspace.personal && (
                  <Badge variant="outline">Personal workspace</Badge>
                )}
              </div>
              {!canManage && (
                <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
                  {permissionDeniedReason('workspace:manage')}
                </p>
              )}
              <div className="max-w-md space-y-2">
                <Label htmlFor={nameId}>Name</Label>
                <Input
                  id={nameId}
                  disabled={!canManage}
                  aria-invalid={Boolean(form.formState.errors.name)}
                  {...form.register('name')}
                />
                {form.formState.errors.name && (
                  <p className="text-sm text-destructive">
                    {form.formState.errors.name.message}
                  </p>
                )}
              </div>
              <Can permission="workspace:manage">
                <Button
                  type="submit"
                  disabled={!form.formState.isDirty || form.formState.isSubmitting}
                >
                  {form.formState.isSubmitting ? 'Saving…' : 'Save'}
                </Button>
              </Can>
            </form>
          </CardContent>
        </Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <Link
            to="/settings/members"
            className="flex items-start gap-3 rounded-lg border p-4 hover:bg-muted/40"
          >
            <Users aria-hidden className="mt-0.5" />
            <span>
              <span className="block font-medium">Members</span>
              <span className="text-sm text-muted-foreground">
                Invite people and choose what they can do.
              </span>
            </span>
          </Link>
          <Link
            to="/settings/audit"
            className="flex items-start gap-3 rounded-lg border p-4 hover:bg-muted/40"
          >
            <ScrollText aria-hidden className="mt-0.5" />
            <span>
              <span className="block font-medium">Audit log</span>
              <span className="text-sm text-muted-foreground">
                Who changed what, and when.
              </span>
            </span>
          </Link>
        </div>
        <SecurityCard />
        <AiCard />
        <DangerZone />
      </div>
      {guard}
    </div>
  );
}

/** Changes only the settings passed in. */
function useUpdateSettings() {
  const { workspace, session } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (settings: Partial<WorkspaceSettings>) =>
      workspaceSchema.parse(
        await apiFetch(`/workspaces/${workspace.id}`, {
          method: 'PATCH',
          body: { version: workspace.version, settings },
        }),
      ),
    onError: (error) => {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: sessionQueryKey(session.user.id) }),
  });
}

function AiCard() {
  const { workspace, session } = useWorkspace();
  const canManage = usePermission('workspace:manage');
  const ids = { ai: useId(), live: useId() };
  const update = useUpdateSettings();
  const { aiEnrichment, aiLiveEvals } = workspace.settings;
  const blockedReason = !canManage
    ? permissionDeniedReason('workspace:manage')
    : !session.aiProvider && !aiEnrichment
      ? 'This server has no AI provider. Whoever runs the server can add one.'
      : null;
  const provider = session.aiProvider
    ? providerLabel(session.aiProvider)
    : 'the server’s AI provider';
  const save = (settings: Partial<WorkspaceSettings>, message: string) =>
    update.mutate(settings, { onSuccess: () => toast.success(message) });

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          AI
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <Label htmlFor={ids.ai}>Suggestions and evaluations</Label>
            <p id={`${ids.ai}-help`} className="text-muted-foreground">
              Suggests better tool descriptions after each import and when someone asks,
              and tests how well an agent uses your tools. Sends tool definitions
              (names, paths, arguments and descriptions), agent instructions and the
              test requests people write to {provider}. Credentials and member details
              are never sent.
            </p>
          </div>
          <Switch
            id={ids.ai}
            aria-describedby={`${ids.ai}-help`}
            checked={aiEnrichment}
            disabled={blockedReason !== null || update.isPending}
            onCheckedChange={(checked) =>
              save({ aiEnrichment: checked }, checked ? 'AI is on' : 'AI is off')
            }
          />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <Label htmlFor={ids.live}>Live evaluations</Label>
            <p id={`${ids.live}-help`} className="text-muted-foreground">
              Lets editors run evaluations that really call read-only tools. What your
              API returns is then sent to {provider}. Tools that change data are never
              called. While this is off, no data from your API is sent.
            </p>
          </div>
          <Switch
            id={ids.live}
            aria-describedby={`${ids.live}-help`}
            checked={aiLiveEvals}
            disabled={blockedReason !== null || !aiEnrichment || update.isPending}
            onCheckedChange={(checked) =>
              save(
                { aiLiveEvals: checked },
                checked ? 'Live evaluations are on' : 'Live evaluations are off',
              )
            }
          />
        </div>
        {blockedReason && (
          <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
            {blockedReason}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function SecurityCard() {
  const { workspace, session } = useWorkspace();
  const { authDisabled } = useAuth();
  const canManage = usePermission('workspace:manage');
  const switchId = useId();
  const verified = session.aal === 'aal2' || authDisabled;
  const update = useUpdateSettings();
  const blockedReason = !canManage
    ? permissionDeniedReason('workspace:manage')
    : !verified && !workspace.settings.requireMfa
      ? 'Verify two-factor authentication on your account first, so you can’t lock yourself out.'
      : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Security
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor={switchId}>Require two-factor authentication</Label>
            <p className="text-muted-foreground">
              Members must verify an authenticator app before using this workspace. API
              keys are not affected.
            </p>
          </div>
          <Switch
            id={switchId}
            checked={workspace.settings.requireMfa}
            disabled={blockedReason !== null || update.isPending}
            onCheckedChange={(checked) =>
              update.mutate(
                { requireMfa: checked },
                {
                  onSuccess: () =>
                    toast.success(
                      checked
                        ? 'Two-factor authentication is now required'
                        : 'No longer required',
                    ),
                },
              )
            }
          />
        </div>
        {blockedReason && (
          <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
            {blockedReason}{' '}
            {canManage && (
              <Link to="/account/security" className="underline">
                Account security
              </Link>
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function DangerZone() {
  const { workspace, workspaces, session, switchWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const [exporting, setExporting] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      apiFetch(`/workspaces/${workspace.id}`, {
        method: 'DELETE',
        body: { confirmName: workspace.name },
      }),
  });

  const exportJson = async () => {
    setExporting(true);
    try {
      await downloadWorkspaceExport(workspace.id, workspace.slug);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    } finally {
      setExporting(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await remove.mutateAsync();
      setConfirming(false);
      const personal = workspaces.find((w) => w.personal);
      if (personal) switchWorkspace(personal.id);
      await queryClient.invalidateQueries({
        queryKey: sessionQueryKey(session.user.id),
      });
      navigate('/');
      toast.success(`Deleted ${workspace.name}`, {
        description:
          'Its keys and credentials stopped working. Data is purged after 30 days.',
      });
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle as="h2" className="text-base">
          Data
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium">Export workspace</p>
            <p className="text-muted-foreground">
              Projects, tools, toolsets, policies and hooks as JSON. Secrets are never
              included.
            </p>
          </div>
          <Can permission="workspace:manage">
            <Button
              variant="outline"
              onClick={() => void exportJson()}
              disabled={exporting}
            >
              {exporting ? 'Exporting…' : 'Export JSON'}
            </Button>
          </Can>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <div>
            <p className="font-medium">Delete workspace</p>
            <p className="text-muted-foreground">
              {workspace.personal
                ? 'Your personal workspace can’t be deleted.'
                : 'Revokes every API key and credential right away. Everything is purged after 30 days.'}
            </p>
          </div>
          {!workspace.personal && (
            <Can permission="workspace:manage">
              <Button variant="destructive" onClick={() => setConfirming(true)}>
                Delete workspace
              </Button>
            </Can>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete ${workspace.name}?`}
        description="Members lose access, API keys and credentials stop working immediately, and all data is purged after 30 days. This can’t be undone."
        confirmLabel="Delete workspace"
        destructive
        confirmText={workspace.name}
        pending={remove.isPending}
        onConfirm={confirmDelete}
      />
    </Card>
  );
}
