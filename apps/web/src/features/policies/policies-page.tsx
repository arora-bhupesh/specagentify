import { PageHeader } from '@/components/page-header';
import { PolicyList } from './policy-list';

/** Every policy in the workspace, in the order agents see them. */
export function PoliciesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Policies"
        description="Guidance tells agents how to use your tools. Enforced rules block calls before they reach your API. Higher priority comes first."
      />
      <PolicyList emptyText="Add guidance like “Confirm with the user before refunds”, or a rule like “Agents may only read”." />
    </div>
  );
}
