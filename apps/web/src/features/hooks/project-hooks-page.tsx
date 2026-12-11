import type { ProjectDetail } from '@specagentify/shared';
import { useOutletContext } from 'react-router-dom';
import { HookList } from './hook-list';

/** The project's Hooks tab: the hooks that can apply to its tools. */
export function ProjectHooksPage() {
  const project = useOutletContext<ProjectDetail>();
  return (
    <section aria-labelledby="project-hooks-heading" className="space-y-3">
      <div>
        <h3 id="project-hooks-heading" className="font-medium">
          Hooks that apply here
        </h3>
        <p className="text-sm text-muted-foreground">
          Workspace hooks and this project’s own, in the order calls run them.
        </p>
      </div>
      <HookList
        compact
        query={{ projectId: project.id }}
        defaults={{ scope: 'PROJECT', projectId: project.id }}
        emptyText="No hooks apply to this project yet."
      />
    </section>
  );
}
