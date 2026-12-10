import type { Project } from '@specagentify/shared';
import { FolderKanban, Plus, Search, Trash2 } from 'lucide-react';
import { useDeferredValue, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Can } from '@/components/can';
import { type Column, DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePermission } from '@/features/workspaces/workspace-context';
import { formatRelative } from '@/lib/format';
import { useProjects } from './api';
import { CreateProjectDialog } from './create-project-dialog';

const columns: Column<Project>[] = [
  {
    id: 'name',
    header: 'Project',
    cell: (project) => (
      <div className="min-w-0">
        <Link
          to={`/projects/${project.slug}`}
          className="font-medium hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {project.name}
        </Link>
        <div className="truncate font-mono text-xs text-muted-foreground">
          {project.slug}
        </div>
      </div>
    ),
  },
  {
    id: 'environment',
    header: 'Default environment',
    hideOnMobile: true,
    cell: (project) =>
      project.defaultEnvironment ? (
        <span
          className="block max-w-[32ch] truncate font-mono text-xs"
          title={project.defaultEnvironment.baseUrl}
        >
          {project.defaultEnvironment.baseUrl}
        </span>
      ) : (
        <Badge variant="outline">No base URL yet</Badge>
      ),
  },
  {
    id: 'updated',
    header: 'Updated',
    hideOnMobile: true,
    className: 'whitespace-nowrap',
    cell: (project) => (
      <time dateTime={project.updatedAt} className="text-muted-foreground">
        {formatRelative(project.updatedAt)}
      </time>
    ),
  },
];

export function ProjectsPage() {
  const [params, setParams] = useSearchParams();
  const canCreate = usePermission('projects:write');
  // `?new=1` (e.g. from the dashboard checklist) opens the create dialog once.
  const [createOpen, setCreateOpen] = useState(
    () => canCreate && params.get('new') === '1',
  );
  useEffect(() => {
    if (params.has('new')) {
      setParams(
        (current) => {
          current.delete('new');
          return current;
        },
        { replace: true },
      );
    }
  }, [params, setParams]);
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const projects = useProjects(query);
  const rows = projects.data?.pages.flatMap((page) => page.items);

  const createButton = (
    <Can permission="projects:write">
      <Button onClick={() => setCreateOpen(true)}>
        <Plus aria-hidden /> New project
      </Button>
    </Can>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Each project turns one API into tools your agents can call."
        actions={
          <>
            <Button variant="ghost" asChild>
              <Link to="/projects/trash">
                <Trash2 aria-hidden /> Trash
              </Link>
            </Button>
            {createButton}
          </>
        }
      />

      {projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : (
        <>
          {(query || (rows?.length ?? 0) > 0) && (
            <div className="relative max-w-sm">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                aria-label="Search projects"
                placeholder="Search by name or slug"
                className="pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          )}
          <DataTable
            label="Projects"
            columns={columns}
            rows={rows}
            getRowId={(project) => project.id}
            loading={projects.isPending}
            empty={
              query ? (
                <EmptyState
                  icon={Search}
                  title="No matching projects"
                  description={`Nothing matches “${query}”. Try a different name or slug.`}
                  action={
                    <Button variant="outline" onClick={() => setSearch('')}>
                      Clear search
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  icon={FolderKanban}
                  title="Create your first project"
                  description="A project groups the tools generated from one API’s OpenAPI spec, with its base URLs and credentials."
                  action={createButton}
                />
              )
            }
            footer={
              projects.hasNextPage ? (
                <Button
                  variant="ghost"
                  className="w-full"
                  disabled={projects.isFetchingNextPage}
                  onClick={() => void projects.fetchNextPage()}
                >
                  {projects.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              ) : undefined
            }
          />
        </>
      )}

      <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
