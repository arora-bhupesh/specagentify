import type { LucideIcon } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';

type ComingSoonPageProps = {
  title: string;
  description: string;
  icon: LucideIcon;
  /** What will live here, in user terms. */
  details: string;
};

/** Placeholder for sections later stories build (keeps navigation complete). */
export function ComingSoonPage({
  title,
  description,
  icon,
  details,
}: ComingSoonPageProps) {
  return (
    <div className="space-y-6">
      <PageHeader title={title} description={description} />
      <EmptyState icon={icon} title="Coming soon" description={details} />
    </div>
  );
}
