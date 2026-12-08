import { zodResolver } from '@hookform/resolvers/zod';
import { type ProjectDetail, projectSlugSchema } from '@specagentify/shared';
import { useEffect, useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { z } from 'zod';
import { Can } from '@/components/can';
import { showUndoToast } from '@/components/undo-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { isApiError } from '@/lib/api-client';
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useChangeProjectSlug, useDeleteProject, useRestoreProject } from './api';

const slugForm = z.object({ slug: projectSlugSchema });

function ChangeSlugDialog({
  project,
  open,
  onOpenChange,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const changeSlug = useChangeProjectSlug(project.slug);
  const inputId = useId();
  const form = useForm<z.infer<typeof slugForm>>({
    resolver: zodResolver(slugForm),
    defaultValues: { slug: project.slug },
  });

  useEffect(() => {
    if (open) form.reset({ slug: project.slug });
  }, [open, project.slug, form]);

  const onSubmit = form.handleSubmit(async ({ slug }) => {
    if (slug === project.slug) {
      onOpenChange(false);
      return;
    }
    try {
      const updated = await changeSlug.mutateAsync({ slug, version: project.version });
      toast.success(`Slug changed to ${updated.slug}`);
      onOpenChange(false);
      navigate(`/projects/${updated.slug}/settings`, { replace: true });
    } catch (error) {
      if (isApiError(error, 'VERSION_CONFLICT')) {
        toast.error('Someone else changed this project', {
          description: 'Reload the page and try again.',
        });
        return;
      }
      if (!applyServerFieldErrors(error, form.setError, { slug: 'slug' })) {
        const described = describeError(error);
        toast.error(described.title, { description: described.description });
      }
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change slug</DialogTitle>
          <DialogDescription>
            Links, MCP URLs and tool names that use{' '}
            <span className="font-mono">{project.slug}</span> stop working. Update your
            agents’ configuration afterwards.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor={inputId}>New slug</Label>
            <Input
              id={inputId}
              className="font-mono"
              autoComplete="off"
              aria-invalid={Boolean(form.formState.errors.slug)}
              {...form.register('slug')}
            />
            {form.formState.errors.slug && (
              <p className="text-sm text-destructive">
                {form.formState.errors.slug.message}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? 'Changing…' : 'Change slug'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DangerZone({ project }: { project: ProjectDetail }) {
  const navigate = useNavigate();
  const remove = useDeleteProject();
  const restore = useRestoreProject();
  const [slugOpen, setSlugOpen] = useState(false);

  const onDelete = async () => {
    try {
      const deleted = await remove.mutateAsync(project.slug);
      navigate('/projects');
      showUndoToast({
        message: `Deleted ${deleted.name}`,
        undoneMessage: `Restored ${deleted.name}`,
        onUndo: () => restore.mutateAsync(deleted.slug),
      });
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  return (
    <Card className="border-destructive/40">
      <CardHeader>
        <CardTitle className="text-base">Danger zone</CardTitle>
      </CardHeader>
      <CardContent className="divide-y">
        <div className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-medium">Change slug</h3>
            <p className="text-sm text-muted-foreground">
              Currently <span className="font-mono">{project.slug}</span>. Existing URLs
              stop working.
            </p>
          </div>
          <Can permission="projects:write">
            <Button variant="outline" onClick={() => setSlugOpen(true)}>
              Change slug
            </Button>
          </Can>
        </div>
        <div className="flex flex-col gap-3 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-medium">Delete project</h3>
            <p className="text-sm text-muted-foreground">
              Moves it to the trash. You can restore it for 7 days.
            </p>
          </div>
          <Can permission="projects:write">
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => void onDelete()}
            >
              {remove.isPending ? 'Deleting…' : 'Delete project'}
            </Button>
          </Can>
        </div>
      </CardContent>
      <ChangeSlugDialog project={project} open={slugOpen} onOpenChange={setSlugOpen} />
    </Card>
  );
}
