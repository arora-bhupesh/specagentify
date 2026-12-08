import type { Project } from '@specagentify/shared';
import { ArchiveRestore, Trash2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useRestoreProject, useTrash } from './api';

export function TrashPage() {
  const trash = useTrash();
  const restore = useRestoreProject();
  const navigate = useNavigate();

  const onRestore = async (project: Project) => {
    try {
      const restored = await restore.mutateAsync(project.slug);
      toast.success(`Restored ${restored.name}`, {
        action: {
          label: 'Open',
          onClick: () => navigate(`/projects/${restored.slug}`),
        },
      });
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };

  const columns: Column<Project>[] = [
    {
      id: 'name',
      header: 'Project',
      cell: (project) => (
        <div>
          <div className="font-medium">{project.name}</div>
          <div className="font-mono text-xs text-muted-foreground">{project.slug}</div>
        </div>
      ),
    },
    {
      id: 'deleted',
      header: 'Deleted',
      hideOnMobile: true,
      cell: (project) =>
        project.deletedAt && (
          <time dateTime={project.deletedAt} title={formatDateTime(project.deletedAt)}>
            {formatRelative(project.deletedAt)}
          </time>
        ),
    },
    {
      id: 'until',
      header: 'Restorable until',
      hideOnMobile: true,
      cell: (project) =>
        project.restorableUntil && (
          <time dateTime={project.restorableUntil}>
            {formatDateTime(project.restorableUntil)}
          </time>
        ),
    },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      className: 'text-right',
      cell: (project) => (
        <Can permission="projects:write">
          <Button
            variant="outline"
            size="sm"
            disabled={restore.isPending && restore.variables === project.slug}
            onClick={() => void onRestore(project)}
          >
            <ArchiveRestore aria-hidden /> Restore
          </Button>
        </Can>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={
          <Link to="/projects" className="hover:underline">
            Projects
          </Link>
        }
        title="Trash"
        description="Deleted projects stay here for 7 days, then they’re removed for good."
      />
      {trash.isError ? (
        <ErrorState error={trash.error} onRetry={() => void trash.refetch()} />
      ) : (
        <DataTable
          label="Deleted projects"
          columns={columns}
          rows={trash.data}
          getRowId={(project) => project.id}
          loading={trash.isPending}
          empty={
            <EmptyState
              icon={Trash2}
              title="Trash is empty"
              description="When you delete a project you can restore it from here for 7 days."
            />
          }
        />
      )}
    </div>
  );
}
