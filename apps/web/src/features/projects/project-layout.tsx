import { NavLink, Outlet, useParams } from 'react-router-dom';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useProject } from './api';

const tabs = [
  { to: '', label: 'Overview', end: true },
  { to: 'tools', label: 'Tools', end: false },
  { to: 'suggestions', label: 'Suggestions', end: false },
  { to: 'evals', label: 'Evals', end: false },
  { to: 'toolsets', label: 'Toolsets', end: false },
  { to: 'policies', label: 'Policies', end: false },
  { to: 'hooks', label: 'Hooks', end: false },
  { to: 'import', label: 'Import', end: false },
  { to: 'credentials', label: 'Credentials', end: false },
  { to: 'connect', label: 'Connect', end: false },
  { to: 'activity', label: 'Activity', end: false },
  { to: 'settings', label: 'Settings', end: false },
];

export function useProjectSlug(): string {
  const { slug } = useParams();
  if (!slug) throw new Error('Route is missing :slug');
  return slug;
}

export function ProjectLayout() {
  const slug = useProjectSlug();
  const project = useProject(slug);

  if (project.isPending) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading project">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-9 w-80" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (project.isError) {
    return <ErrorState error={project.error} onRetry={() => void project.refetch()} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={<span className="font-mono">{project.data.slug}</span>}
        title={project.data.name}
        description={project.data.description ?? undefined}
      />
      <nav aria-label="Project sections" className="flex flex-wrap gap-1 border-b">
        {tabs.map((tab) => (
          <NavLink
            key={tab.label}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              cn(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={project.data} />
    </div>
  );
}
