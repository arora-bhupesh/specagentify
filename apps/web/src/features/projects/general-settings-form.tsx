import { zodResolver } from '@hookform/resolvers/zod';
import {
  type AutoAcceptMode,
  autoAcceptModes,
  permissionDeniedReason,
  type ProjectDetail,
  MAX_REDACT_PATHS,
  projectNameSchema,
  redactPathSchema,
  type UpdateProjectInput,
} from '@specagentify/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import {
  type Control,
  Controller,
  useForm,
  type UseFormRegister,
} from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { selectClass } from '@/features/tools/filter-select';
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
  logPayloads: z.boolean(),
  encryptPayloads: z.boolean(),
  retentionDays: z.coerce
    .number<string | number>({ message: 'Enter a number of days' })
    .int('Use whole days')
    .min(1, 'At least 1 day')
    .max(365, 'At most 365 days'),
  payloadCapKb: z.coerce
    .number<string | number>({ message: 'Enter a size in KB' })
    .int('Use whole KB')
    .min(1, 'At least 1 KB')
    .max(512, 'At most 512 KB'),
  autoAcceptEnrichment: z.enum(autoAcceptModes),
  redactPaths: z.string().superRefine((text, ctx) => {
    const paths = linesOf(text);
    if (paths.length > MAX_REDACT_PATHS) {
      ctx.addIssue({ code: 'custom', message: `At most ${MAX_REDACT_PATHS} paths` });
    }
    const bad = paths.find((path) => !redactPathSchema.safeParse(path).success);
    if (bad) {
      ctx.addIssue({
        code: 'custom',
        message: `"${bad}" isn’t a dot path like customer.email or items.*.ssn`,
      });
    }
  }),
});

function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

type FormInput = z.input<typeof formSchema>;
type FormValues = z.output<typeof formSchema>;

function toForm(project: ProjectDetail): FormInput {
  return {
    name: project.name,
    description: project.description ?? '',
    toolNamePrefix: project.toolNamePrefix,
    timeoutSeconds: String(Math.round(project.settings.requestTimeoutMs / 1000)),
    logPayloads: project.settings.logPayloads,
    encryptPayloads: project.settings.encryptPayloads,
    retentionDays: String(project.settings.activityRetentionDays),
    payloadCapKb: String(project.settings.payloadCapKb),
    redactPaths: project.settings.redactPaths.join('\n'),
    autoAcceptEnrichment: project.settings.autoAcceptEnrichment,
  };
}

const labels: Record<keyof FormInput, string> = {
  name: 'Name',
  description: 'Description',
  toolNamePrefix: 'Prefix tool names',
  timeoutSeconds: 'Request timeout (s)',
  logPayloads: 'Store arguments and results',
  encryptPayloads: 'Encrypt stored payloads',
  retentionDays: 'Keep activity (days)',
  payloadCapKb: 'Payload limit (KB)',
  redactPaths: 'Extra fields to redact',
  autoAcceptEnrichment: 'Accept AI suggestions automatically',
};

const autoAcceptLabels: Record<AutoAcceptMode, string> = {
  none: 'Never: review every suggestion',
  descriptions: 'Missing argument descriptions only',
  all: 'Everything that fills a gap',
};

function display(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (autoAcceptModes.includes(value as AutoAcceptMode))
    return autoAcceptLabels[value as AutoAcceptMode];
  if (typeof value === 'string' && value.includes('\n'))
    return linesOf(value).join(', ');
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
    logPayloads: useId(),
    encrypt: useId(),
    retention: useId(),
    cap: useId(),
    paths: useId(),
    autoAccept: useId(),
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
    const settings: NonNullable<UpdateProjectInput['settings']> = {};
    if (dirty.timeoutSeconds) settings.requestTimeoutMs = values.timeoutSeconds * 1000;
    if (dirty.logPayloads) settings.logPayloads = values.logPayloads;
    if (dirty.encryptPayloads) settings.encryptPayloads = values.encryptPayloads;
    if (dirty.retentionDays) settings.activityRetentionDays = values.retentionDays;
    if (dirty.payloadCapKb) settings.payloadCapKb = values.payloadCapKb;
    if (dirty.redactPaths) settings.redactPaths = linesOf(values.redactPaths);
    if (dirty.autoAcceptEnrichment)
      settings.autoAcceptEnrichment = values.autoAcceptEnrichment;
    if (Object.keys(settings).length > 0) input.settings = settings;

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

            <section
              aria-labelledby={`${ids.logPayloads}-title`}
              className="space-y-5 border-t pt-5"
            >
              <div>
                <h3 id={`${ids.logPayloads}-title`} className="text-sm font-semibold">
                  Activity log
                </h3>
                <p className="text-xs text-muted-foreground">
                  Every tool call is listed on the Activity tab. Secrets and personal
                  data are always redacted before anything is stored.
                </p>
              </div>
              <SwitchRow
                id={ids.logPayloads}
                label="Store arguments and results"
                help="Off: only status, timing and errors are kept."
                control={control}
                name="logPayloads"
              />
              <SwitchRow
                id={ids.encrypt}
                label="Encrypt stored arguments and results"
                help="For APIs that return personal data. Needs encryption keys on the server."
                control={control}
                name="encryptPayloads"
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField
                  id={ids.retention}
                  label="Keep activity for (days)"
                  maxValue={365}
                  error={formState.errors.retentionDays?.message}
                  {...register('retentionDays')}
                />
                <NumberField
                  id={ids.cap}
                  label="Payload limit per side (KB)"
                  maxValue={512}
                  error={formState.errors.payloadCapKb?.message}
                  {...register('payloadCapKb')}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor={ids.paths}>Extra fields to redact</Label>
                <Textarea
                  id={ids.paths}
                  rows={3}
                  className="font-mono text-xs"
                  placeholder={'customer.email\nitems.*.phone'}
                  aria-invalid={Boolean(formState.errors.redactPaths)}
                  aria-describedby={`${ids.paths}-help`}
                  {...register('redactPaths')}
                />
                <p id={`${ids.paths}-help`} className="text-xs text-muted-foreground">
                  One dot path per line, in arguments or results; * matches any key or
                  list item.
                </p>
                {formState.errors.redactPaths && (
                  <p className="text-sm text-destructive">
                    {formState.errors.redactPaths.message}
                  </p>
                )}
              </div>
            </section>

            <div className="space-y-2 border-t pt-5">
              <Label htmlFor={ids.autoAccept}>
                Accept AI suggestions automatically
              </Label>
              <select
                id={ids.autoAccept}
                className={selectClass}
                aria-describedby={`${ids.autoAccept}-help`}
                {...register('autoAcceptEnrichment')}
              >
                {autoAcceptModes.map((mode) => (
                  <option key={mode} value={mode}>
                    {autoAcceptLabels[mode]}
                  </option>
                ))}
              </select>
              <p
                id={`${ids.autoAccept}-help`}
                className="text-xs text-muted-foreground"
              >
                Text you wrote is never replaced, and you can undo anything accepted on
                the Suggestions tab.
              </p>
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

function SwitchRow({
  id,
  label,
  help,
  control,
  name,
}: {
  id: string;
  label: string;
  help: string;
  control: Control<FormInput, unknown, FormValues>;
  name: 'logPayloads' | 'encryptPayloads';
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <Switch
            id={id}
            checked={field.value}
            onCheckedChange={field.onChange}
            onBlur={field.onBlur}
          />
        )}
      />
    </div>
  );
}

function NumberField({
  id,
  label,
  maxValue,
  error,
  ...input
}: { id: string; label: string; maxValue: number; error?: string } & ReturnType<
  UseFormRegister<FormInput>
>) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={maxValue}
        aria-invalid={Boolean(error)}
        {...input}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
