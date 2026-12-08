import { zodResolver } from '@hookform/resolvers/zod';
import {
  permissionDeniedReason,
  type ProjectDetail,
  projectNameSchema,
  type UpdateProjectInput,
} from '@specagentify/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { usePermission, useWorkspace } from '@/features/workspaces/workspace-context';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useUnsavedChangesGuard } from '@/lib/unsaved-changes';
import { projectKeys, useUpdateProject } from './api';
import { type FieldDiff, VersionConflictDialog } from './version-conflict-dialog';

const formSchema = z.object({
  name: projectNameSchema,
  description: z.string().trim().max(500, 'Keep the description under 500 characters'),
  toolNamePrefix: z.boolean(),
  timeoutSeconds: z.coerce
    .number<string | number>({ message: 'Enter a number of seconds' })
    .int('Use whole seconds')
    .min(1, 'At least 1 second')
    .max(120, 'At most 120 seconds'),
});

type FormInput = z.input<typeof formSchema>;
type FormValues = z.output<typeof formSchema>;

function toForm(project: ProjectDetail): FormInput {
  return {
    name: project.name,
    description: project.description ?? '',
    toolNamePrefix: project.toolNamePrefix,
    timeoutSeconds: String(Math.round(project.settings.requestTimeoutMs / 1000)),
  };
}

const labels: Record<keyof FormInput, string> = {
  name: 'Name',
  description: 'Description',
  toolNamePrefix: 'Prefix tool names',
  timeoutSeconds: 'Request timeout (s)',
};

function display(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return String(value ?? '');
}

export function GeneralSettingsForm({ project }: { project: ProjectDetail }) {
  const canWrite = usePermission('projects:write');
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const update = useUpdateProject(project.slug);
  const ids = {
    name: useId(),
    description: useId(),
    prefix: useId(),
    timeout: useId(),
  };
  const [baseVersion, setBaseVersion] = useState(project.version);
  const [conflict, setConflict] = useState<{
    current: ProjectDetail;
    mine: FormValues;
  } | null>(null);

  const form = useForm<FormInput, unknown, FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toForm(project),
  });
  const { register, handleSubmit, reset, control, formState, setError } = form;

  // Follow newer server versions while the user has nothing unsaved.
  useEffect(() => {
    if (!formState.isDirty && project.version > baseVersion) {
      reset(toForm(project));
      setBaseVersion(project.version);
    }
  }, [project, baseVersion, formState.isDirty, reset]);

  const guard = useUnsavedChangesGuard(
    formState.isDirty && !formState.isSubmitSuccessful,
  );

  const save = async (values: FormValues, version: number) => {
    const dirty = formState.dirtyFields;
    const input: UpdateProjectInput = { version };
    if (dirty.name) input.name = values.name;
    if (dirty.description) input.description = values.description || null;
    if (dirty.toolNamePrefix) input.toolNamePrefix = values.toolNamePrefix;
    if (dirty.timeoutSeconds)
      input.settings = { requestTimeoutMs: values.timeoutSeconds * 1000 };

    try {
      const saved = await update.mutateAsync(input);
      setConflict(null);
      setBaseVersion(saved.version);
      reset(toForm(saved));
      toast.success('Project settings saved');
    } catch (error) {
      if (isApiError(error, 'VERSION_CONFLICT')) {
        const details = error.body.details as { current?: ProjectDetail } | undefined;
        if (details?.current) {
          setConflict({ current: details.current, mine: values });
          return;
        }
      }
      if (
        !applyServerFieldErrors(error, setError, {
          name: 'name',
          description: 'description',
        })
      ) {
        const described = describeError(error);
        toast.error(described.title, { description: described.description });
      }
    }
  };

  // Fields I changed that they changed too (compared with what I started from).
  const baseline = formState.defaultValues ?? {};
  const diffs: FieldDiff[] = conflict
    ? (Object.keys(formState.dirtyFields) as Array<keyof FormInput>)
        .filter(
          (key) => display(toForm(conflict.current)[key]) !== display(baseline[key]),
        )
        .map((key) => ({
          label: labels[key],
          mine: display(conflict.mine[key]),
          theirs: display(toForm(conflict.current)[key]),
        }))
    : [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">General</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-5"
          noValidate
          onSubmit={handleSubmit((values) => save(values, baseVersion))}
        >
          {!canWrite && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              {permissionDeniedReason('projects:write')}
            </p>
          )}
          <fieldset disabled={!canWrite} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor={ids.name}>Name</Label>
              <Input
                id={ids.name}
                aria-invalid={Boolean(formState.errors.name)}
                {...register('name')}
              />
              <p className="text-xs text-muted-foreground">
                Renaming doesn’t change the slug{' '}
                <span className="font-mono">{project.slug}</span>.
              </p>
              {formState.errors.name && (
                <p className="text-sm text-destructive">
                  {formState.errors.name.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor={ids.description}>Description</Label>
              <Textarea
                id={ids.description}
                rows={3}
                aria-invalid={Boolean(formState.errors.description)}
                {...register('description')}
              />
              {formState.errors.description && (
                <p className="text-sm text-destructive">
                  {formState.errors.description.message}
                </p>
              )}
            </div>

            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor={ids.prefix}>Prefix tool names with the slug</Label>
                <p className="text-xs text-muted-foreground">
                  e.g. <span className="font-mono">{project.slug}_list_pets</span>.
                  Keeps names unique when an agent uses several projects.
                </p>
              </div>
              <Controller
                control={control}
                name="toolNamePrefix"
                render={({ field }) => (
                  <Switch
                    id={ids.prefix}
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    onBlur={field.onBlur}
                  />
                )}
              />
            </div>

            <div className="max-w-xs space-y-2">
              <Label htmlFor={ids.timeout}>Upstream request timeout (seconds)</Label>
              <Input
                id={ids.timeout}
                type="number"
                inputMode="numeric"
                min={1}
                max={120}
                aria-invalid={Boolean(formState.errors.timeoutSeconds)}
                {...register('timeoutSeconds')}
              />
              {formState.errors.timeoutSeconds && (
                <p className="text-sm text-destructive">
                  {formState.errors.timeoutSeconds.message}
                </p>
              )}
            </div>
          </fieldset>

          <div className="flex items-center gap-2">
            <Can permission="projects:write">
              <Button
                type="submit"
                disabled={!formState.isDirty || formState.isSubmitting}
              >
                {formState.isSubmitting ? 'Saving…' : 'Save changes'}
              </Button>
            </Can>
            {formState.isDirty && canWrite && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => reset(toForm(project))}
              >
                Discard
              </Button>
            )}
          </div>
        </form>
      </CardContent>

      <VersionConflictDialog
        open={conflict !== null}
        diffs={diffs}
        pending={update.isPending}
        onCancel={() => setConflict(null)}
        onUseTheirs={() => {
          if (!conflict) return;
          queryClient.setQueryData(
            projectKeys.detail(workspace.id, project.slug),
            conflict.current,
          );
          reset(toForm(conflict.current));
          setBaseVersion(conflict.current.version);
          setConflict(null);
          toast.info('Loaded the latest version');
        }}
        onKeepMine={() => {
          if (!conflict) return;
          void save(conflict.mine, conflict.current.version);
        }}
      />
      {guard}
    </Card>
  );
}
