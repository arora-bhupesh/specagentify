import type { Onboarding, OnboardingStepId } from '@specagentify/shared';
import { CheckCircle2, Circle, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/error-actions';
import { cn } from '@/lib/utils';
import { useCreateDemoProject } from './api';

type StepCopy = {
  title: string;
  description: string;
  /** Link for the step, given the newest project's slug. */
  to: (slug: string) => string;
  action: string;
  secondary?: { label: string; to: (slug: string) => string };
};

const steps: Record<OnboardingStepId, StepCopy> = {
  project: {
    title: 'Create a project',
    description:
      'A project holds one API’s tools. No API handy? Use our demo bookshop.',
    to: () => '/projects?new=1',
    action: 'Create a project',
  },
  environment: {
    title: 'Add a base URL',
    description: 'Tell agents where your API lives, e.g. https://api.example.com.',
    to: (slug) => `/projects/${slug}/settings#environments`,
    action: 'Add a base URL',
  },
  tools: {
    title: 'Import your API spec',
    description: 'Turn an OpenAPI or Swagger file into tools agents can call.',
    to: (slug) => `/projects/${slug}/import`,
    action: 'Import a spec',
  },
  auth: {
    title: 'Set up upstream auth',
    description:
      'Add the credential your API expects. If it needs none, a successful tool call ticks this off.',
    to: (slug) => `/projects/${slug}/credentials`,
    action: 'Add a credential',
    secondary: {
      label: 'No auth needed? Try a tool',
      to: (slug) => `/projects/${slug}/tools`,
    },
  },
  apiKey: {
    title: 'Create an API key',
    description: 'Your agent uses it to reach this project’s tools.',
    to: (slug) => `/connect?project=${slug}`,
    action: 'Create a key',
  },
  mcpCall: {
    title: 'Connect your agent',
    description: 'Add the project to Claude, Cursor or VS Code and make a first call.',
    to: (slug) => `/connect?project=${slug}`,
    action: 'Connect',
  },
};

/** First-run checklist (S16): done steps ticked, the first open one active. */
export function OnboardingChecklist({ onboarding }: { onboarding: Onboarding }) {
  const active = onboarding.steps.find((step) => !step.done)?.id;
  const slug = onboarding.project?.slug;
  const done = onboarding.steps.filter((s) => s.done).length;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle as="h2" className="text-base">
          Get your first agent call working
        </CardTitle>
        <span className="text-sm tabular-nums text-muted-foreground">
          {done} of {onboarding.steps.length} done
        </span>
      </CardHeader>
      <CardContent>
        <ol className="space-y-1">
          {onboarding.steps.map((step, index) => {
            const copy = steps[step.id];
            const isActive = step.id === active;
            return (
              <li
                key={step.id}
                aria-current={isActive ? 'step' : undefined}
                className={cn('flex gap-3 rounded-md p-2', isActive && 'bg-muted')}
              >
                {step.done ? (
                  <CheckCircle2
                    aria-hidden
                    className="mt-0.5 size-5 shrink-0 text-emerald-700 dark:text-emerald-400"
                  />
                ) : (
                  <Circle
                    aria-hidden
                    className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <p
                    className={cn(
                      'text-sm font-medium',
                      step.done && 'text-muted-foreground',
                    )}
                  >
                    <span className="sr-only">
                      Step {index + 1},{' '}
                      {step.done ? 'done' : isActive ? 'next' : 'to do'}:{' '}
                    </span>
                    {copy.title}
                  </p>
                  {isActive && (
                    <>
                      <p className="text-sm text-muted-foreground">
                        {copy.description}
                      </p>
                      <StepActions id={step.id} copy={copy} slug={slug} />
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function StepActions({
  id,
  copy,
  slug,
}: {
  id: OnboardingStepId;
  copy: StepCopy;
  slug: string | undefined;
}) {
  // Steps after the first need a project; step 1 is active without one.
  if (id !== 'project' && !slug) return null;
  const target = copy.to(slug ?? '');
  let extra: ReactNode = null;
  if (id === 'project') extra = <DemoButton />;
  else if (copy.secondary && slug) {
    extra = (
      <Button size="sm" variant="ghost" asChild>
        <Link to={copy.secondary.to(slug)}>{copy.secondary.label}</Link>
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      <Button size="sm" asChild>
        <Link to={target}>{copy.action}</Link>
      </Button>
      {extra}
    </div>
  );
}

function DemoButton() {
  const demo = useCreateDemoProject();
  const navigate = useNavigate();
  const start = async () => {
    try {
      const result = await demo.mutateAsync();
      if (result.operationId) {
        toast.success('Importing the demo bookshop', {
          description: 'Its tools appear in a few seconds.',
          action: { label: 'View progress', onClick: () => navigate('/operations') },
        });
      }
      navigate(`/projects/${result.project.slug}/tools`);
    } catch (error) {
      const described = describeError(error);
      toast.error(described.title, { description: described.description });
    }
  };
  return (
    <Can permission="import:run">
      <Button
        size="sm"
        variant="outline"
        disabled={demo.isPending}
        onClick={() => void start()}
      >
        <Sparkles aria-hidden />
        {demo.isPending ? 'Setting up the demo…' : 'Try the demo API'}
      </Button>
    </Can>
  );
}
