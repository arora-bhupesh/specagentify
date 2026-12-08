import { zodResolver } from '@hookform/resolvers/zod';
import {
  baseUrlSchema,
  createProjectSchema,
  projectNameSchema,
  projectSlugSchema,
  slugify,
} from '@specagentify/shared';
import { useEffect, useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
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
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useCreateProject } from './api';

const formSchema = z.object({
  name: projectNameSchema,
  slug: projectSlugSchema,
  description: z.string().trim().max(500, 'Keep the description under 500 characters'),
  /** Optional: empty, or a valid base URL (keeps the schema's messages). */
  baseUrl: z
    .string()
    .trim()
    .superRefine((value, ctx) => {
      if (!value) return;
      const result = baseUrlSchema.safeParse(value);
      if (!result.success) {
        for (const issue of result.error.issues) {
          ctx.addIssue({ code: 'custom', message: issue.message });
        }
      }
    }),
});

type FormValues = z.input<typeof formSchema>;

const serverFields = {
  name: 'name',
  slug: 'slug',
  description: 'description',
  'environment.baseUrl': 'baseUrl',
} as const;

type CreateProjectDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function CreateProjectDialog({ open, onOpenChange }: CreateProjectDialogProps) {
  const navigate = useNavigate();
  const createProject = useCreateProject();
  const ids = { name: useId(), slug: useId(), description: useId(), baseUrl: useId() };
  const [slugEdited, setSlugEdited] = useState(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    mode: 'onTouched',
    defaultValues: { name: '', slug: '', description: '', baseUrl: '' },
  });
  const { register, handleSubmit, watch, setValue, formState, reset, setError } = form;
  const name = watch('name');

  // Live slug preview from the name until the user edits the slug.
  useEffect(() => {
    if (!slugEdited) {
      setValue('slug', name.trim() ? slugify(name) : '', { shouldValidate: false });
    }
  }, [name, slugEdited, setValue]);

  useEffect(() => {
    if (!open) {
      reset();
      setSlugEdited(false);
    }
  }, [open, reset]);

  const onSubmit = handleSubmit(async (values) => {
    const body = createProjectSchema.parse({
      name: values.name,
      slug: values.slug,
      description: values.description?.trim() ? values.description : undefined,
      environment: values.baseUrl
        ? { name: 'production', baseUrl: values.baseUrl }
        : undefined,
    });
    try {
      const project = await createProject.mutateAsync(body);
      toast.success(`Created ${project.name}`);
      onOpenChange(false);
      navigate(`/projects/${project.slug}`);
    } catch (error) {
      const mapped = applyServerFieldErrors(error, setError, serverFields);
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
          <DialogTitle>Create a project</DialogTitle>
          <DialogDescription>
            A project holds the tools for one upstream API. You can import its OpenAPI
            spec next.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor={ids.name}>Name</Label>
            <Input
              id={ids.name}
              placeholder="Petstore API"
              autoFocus
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? `${ids.name}-error` : undefined}
              {...register('name')}
            />
            {errors.name && (
              <p id={`${ids.name}-error`} className="text-sm text-destructive">
                {errors.name.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor={ids.slug}>Slug</Label>
            <Input
              id={ids.slug}
              className="font-mono"
              aria-invalid={Boolean(errors.slug)}
              aria-describedby={`${ids.slug}-help${errors.slug ? ` ${ids.slug}-error` : ''}`}
              {...register('slug', { onChange: () => setSlugEdited(true) })}
            />
            <p id={`${ids.slug}-help`} className="text-xs text-muted-foreground">
              Used in URLs and tool names. Renaming the project later won’t change it.
            </p>
            {errors.slug && (
              <p id={`${ids.slug}-error`} className="text-sm text-destructive">
                {errors.slug.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor={ids.description}>
              Description <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id={ids.description}
              rows={2}
              aria-invalid={Boolean(errors.description)}
              {...register('description')}
            />
            {errors.description && (
              <p className="text-sm text-destructive">{errors.description.message}</p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor={ids.baseUrl}>
              Base URL <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id={ids.baseUrl}
              type="url"
              inputMode="url"
              placeholder="https://api.example.com/v1"
              aria-invalid={Boolean(errors.baseUrl)}
              aria-describedby={`${ids.baseUrl}-help${errors.baseUrl ? ` ${ids.baseUrl}-error` : ''}`}
              {...register('baseUrl')}
            />
            <p id={`${ids.baseUrl}-help`} className="text-xs text-muted-foreground">
              Where agents’ calls go. Becomes the “production” environment; tools can
              only call hosts listed in your environments.
            </p>
            {errors.baseUrl && (
              <p id={`${ids.baseUrl}-error`} className="text-sm text-destructive">
                {errors.baseUrl.message}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={formState.isSubmitting}>
              {formState.isSubmitting ? 'Creating…' : 'Create project'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
