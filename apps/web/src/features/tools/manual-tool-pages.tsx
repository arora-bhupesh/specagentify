import type { ManualToolDefinition } from '@specagentify/shared';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { useCreateManualTool, useUpdateManualTool } from './api';
import { ManualToolForm } from './manual-tool-form';
import { useToolContext } from './tool-detail-layout';

export function NewManualToolPage() {
  const slug = useProjectSlug();
  const create = useCreateManualTool(slug);
  const navigate = useNavigate();
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">New manual tool</h2>
      <ManualToolForm
        pending={create.isPending}
        submitLabel="Create tool"
        onSubmit={async (definition) => {
          try {
            const tool = await create.mutateAsync(definition);
            toast.success('Tool created');
            navigate(`../${tool.id}`, { relative: 'path' });
          } catch (error) {
            const described = describeError(error);
            toast.error(described.title, { description: described.description });
          }
        }}
      />
    </div>
  );
}

export function EditManualDefinition() {
  const { slug, tool } = useToolContext();
  const update = useUpdateManualTool(slug, tool.id);
  if (tool.source !== 'MANUAL' || !tool.manualDefinition) {
    return (
      <p className="text-sm text-muted-foreground">
        Only manual tools have an endpoint definition.
      </p>
    );
  }
  return (
    <ManualToolForm
      initial={tool.manualDefinition as ManualToolDefinition}
      pending={update.isPending}
      submitLabel="Save definition"
      onSubmit={async (definition) => {
        try {
          await update.mutateAsync({ version: tool.version, definition });
          toast.success('Definition saved');
        } catch (error) {
          const described = describeError(error);
          toast.error(described.title, { description: described.description });
        }
      }}
    />
  );
}
