import { zodResolver } from '@hookform/resolvers/zod';
import {
  permissionDeniedReason,
  roleLabels,
  workspaceNameSchema,
  workspaceSchema,
} from '@specagentify/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { useEffect, useId } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Can } from '@/components/can';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
            <CardTitle className="text-base">General</CardTitle>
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
        <EmptyState
          icon={Users}
          title="Members and roles are coming soon"
          description="You’ll be able to invite teammates as Admins, Editors or Viewers, require MFA and review the audit log."
        />
      </div>
      {guard}
    </div>
  );
}
