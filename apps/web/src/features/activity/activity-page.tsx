import { PageHeader } from '@/components/page-header';
import { useProjectSlug } from '@/features/projects/project-layout';
import { ActivityView } from './activity-view';

export function ActivityPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Activity"
        description="Every tool call your agents and teammates made: what ran, who called it, how long it took and why it failed."
      />
      <ActivityView />
    </div>
  );
}

/** The project's Activity tab. */
export function ProjectActivityPage() {
  return <ActivityView projectSlug={useProjectSlug()} />;
}
