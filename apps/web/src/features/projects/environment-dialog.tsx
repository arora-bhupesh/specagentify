import { zodResolver } from '@hookform/resolvers/zod';
import {
  baseUrlSchema,
  type Environment,
  environmentNameSchema,
  hostPatternSchema,
  MAX_EXTRA_ALLOWED_HOSTS,
} from '@specagentify/shared';
import { useEffect, useId } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useCreateEnvironment, useUpdateEnvironment } from './api';

/** One host per line (or comma-separated) → validated list. */
const hostsField = z.string().transform((value, ctx) => {
  const hosts = value
    .split(/[\s,]+/)
    .map((host) => host.trim())
    .filter(Boolean);
  if (hosts.length > MAX_EXTRA_ALLOWED_HOSTS) {
    ctx.addIssue({ code: 'custom', message: `Up to ${MAX_EXTRA_ALLOWED_HOSTS} hosts` });
    return z.NEVER;
  }
  const parsed: string[] = [];
  for (const host of hosts) {
    const result = hostPatternSchema.safeParse(host);
    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        message: `“${host}” isn’t a valid host or *.domain pattern`,
      });
      return z.NEVER;
    }
    parsed.push(result.data);
  }
  return parsed;
});

const formSchema = z.object({
  name: environmentNameSchema,
  baseUrl: baseUrlSchema,
  extraAllowedHosts: hostsField,
});

type FormInput = z.input<typeof formSchema>;
type FormValues = z.output<typeof formSchema>;

type EnvironmentDialogProps = {
  projectSlug: string;
  /** Edit this environment; omit to create. */
  environment?: Environment;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function EnvironmentDialog({
  projectSlug,
  environment,
  open,
  onOpenChange,
}: EnvironmentDialogProps) {
  const create = useCreateEnvironment(projectSlug);
  const update = useUpdateEnvironment(projectSlug);
  const ids = { name: useId(), baseUrl: useId(), hosts: useId() };
  const form = useForm<FormInput, unknown, FormValues>({
    resolver: zodResolver(formSchema),
    mode: 'onTouched',
  });
  const { register, handleSubmit, reset, formState, setError } = form;

  useEffect(() => {
    if (open) {
      reset({
        name: environment?.name ?? (environment ? '' : 'production'),
        baseUrl: environment?.baseUrl ?? '',
        extraAllowedHosts: environment?.extraAllowedHosts.join('\n') ?? '',
      });
    }
  }, [open, environment, reset]);

  const onSubmit = handleSubmit(async (values) => {
    try {
      if (environment) {
        await update.mutateAsync({
          id: environment.id,
          input: { version: environment.version, ...values },
        });
        toast.success(`Saved ${values.name}`);
      } else {
        await create.mutateAsync(values);
        toast.success(`Added ${values.name}`);
      }
      onOpenChange(false);
    } catch (error) {
      if (isApiError(error, 'VERSION_CONFLICT')) {
        toast.error('Someone else changed this environment', {
          description:
            'We loaded the latest version. Review it and apply your change again.',
        });
        onOpenChange(false);
        return;
      }
      const mapped = applyServerFieldErrors(error, setError, {
        name: 'name',
        baseUrl: 'baseUrl',
        extraAllowedHosts: 'extraAllowedHosts',
      });
      if (!mapped) {
        const described = describeError(error);
        toast.error(described.title, { description: described.description });
      }
    }
  });

  const errors = formState.errors;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {environment ? `Edit ${environment.name}` : 'Add an environment'}
          </DialogTitle>
          <DialogDescription>
            Tools in this project can only call the hosts of its environments.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor={ids.name}>Name</Label>
            <Input
              id={ids.name}
              placeholder="production"
              aria-invalid={Boolean(errors.name)}
              {...register('name')}
            />
            {errors.name && (
              <p className="text-sm text-destructive">{errors.name.message}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={ids.baseUrl}>Base URL</Label>
            <Input
              id={ids.baseUrl}
              type="url"
              inputMode="url"
              placeholder="https://api.example.com/v1"
              className="font-mono"
              aria-invalid={Boolean(errors.baseUrl)}
              {...register('baseUrl')}
            />
            {errors.baseUrl && (
              <p className="text-sm text-destructive">{errors.baseUrl.message}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={ids.hosts}>
              Extra allowed hosts{' '}
              <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id={ids.hosts}
              rows={3}
              className="font-mono"
              placeholder={'files.example.com\n*.cdn.example.com'}
              aria-describedby={`${ids.hosts}-help`}
              aria-invalid={Boolean(errors.extraAllowedHosts)}
              {...register('extraAllowedHosts')}
            />
            <p id={`${ids.hosts}-help`} className="text-xs text-muted-foreground">
              One per line. Only needed if the API redirects or links to other hosts.
              <span className="font-mono"> *.example.com</span> matches subdomains.
            </p>
            {errors.extraAllowedHosts && (
              <p className="text-sm text-destructive">
                {errors.extraAllowedHosts.message}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={formState.isSubmitting}>
              {formState.isSubmitting
                ? 'Saving…'
                : environment
                  ? 'Save'
                  : 'Add environment'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
