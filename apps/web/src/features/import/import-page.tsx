import type { ImportPreview } from '@specagentify/shared';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/error-state';
import { useProjectSlug } from '@/features/projects/project-layout';
import { describeError } from '@/lib/error-actions';
import { cn } from '@/lib/utils';
import { useCommitImport, usePreviewImport } from './api';
import { DoneStep } from './done-step';
import { ReviewStep } from './review-step';
import { SourceStep } from './source-step';

type Step =
  | { name: 'source' }
  | { name: 'review'; preview: ImportPreview }
  | { name: 'done'; operationId: string };

const steps = ['Source', 'Review', 'Done'] as const;

/** Import an OpenAPI spec: choose a source → review the diff → follow the job. */
export function ImportPage() {
  const slug = useProjectSlug();
  const [step, setStep] = useState<Step>({ name: 'source' });
  const preview = usePreviewImport(slug);
  const commit = useCommitImport(slug);
  const current = step.name === 'source' ? 0 : step.name === 'review' ? 1 : 2;

  const fail = (error: unknown) => {
    const described = describeError(error);
    toast.error(described.title, { description: described.description });
  };

  return (
    <div className="space-y-6">
      <ol aria-label="Import steps" className="flex gap-4 text-sm">
        {steps.map((label, index) => (
          <li
            key={label}
            aria-current={index === current ? 'step' : undefined}
            className={cn(
              'flex items-center gap-2',
              index === current
                ? 'font-medium text-foreground'
                : 'text-muted-foreground',
            )}
          >
            <span
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-full border text-xs',
                index <= current && 'border-primary bg-primary text-primary-foreground',
              )}
            >
              {index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>

      {step.name === 'source' && (
        <>
          {preview.isError && <ErrorState error={preview.error} />}
          <SourceStep
            pending={preview.isPending}
            onSubmit={(source) =>
              preview.mutate(source, {
                onSuccess: (result) => setStep({ name: 'review', preview: result }),
              })
            }
          />
        </>
      )}

      {step.name === 'review' && (
        <ReviewStep
          slug={slug}
          preview={step.preview}
          pending={commit.isPending}
          onBack={() => {
            preview.reset();
            setStep({ name: 'source' });
          }}
          onCommit={(body) =>
            commit.mutate(
              { previewId: step.preview.previewId, body },
              {
                onSuccess: (operation) =>
                  setStep({ name: 'done', operationId: operation.id }),
                onError: fail,
              },
            )
          }
        />
      )}

      {step.name === 'done' && (
        <DoneStep
          slug={slug}
          operationId={step.operationId}
          onRestart={() => {
            preview.reset();
            commit.reset();
            setStep({ name: 'source' });
          }}
        />
      )}
    </div>
  );
}
