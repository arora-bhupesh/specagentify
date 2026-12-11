import { PageHeader } from '@/components/page-header';
import { HookList } from './hook-list';

/** Every hook in the workspace, grouped by when it runs. */
export function HooksPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Hooks"
        description="Change requests before they reach your API, reshape what agents get back, or rewrite errors. Workspace hooks run first, then project, then tool; higher priority first."
      />
      <HookList emptyText="Add a header every call needs, trim large responses, or turn API errors into messages agents can act on." />
    </div>
  );
}
