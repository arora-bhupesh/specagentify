import { AlertTriangle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/error-actions';
import { cn } from '@/lib/utils';

type ErrorStateProps = {
  error: unknown;
  onRetry?: () => void;
  className?: string;
};

/** Inline error for a failed query, with the next step for its error code. */
export function ErrorState({ error, onRetry, className }: ErrorStateProps) {
  const described = describeError(error);
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center gap-3 rounded-lg border border-destructive/40 px-6 py-10 text-center',
        className,
      )}
    >
      <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden />
      <h2 className="text-base font-semibold">{described.title}</h2>
      {described.description && (
        <p className="max-w-md text-sm text-muted-foreground">
          {described.description}
        </p>
      )}
      <div className="flex gap-2">
        {(described.action === 'retry' || described.action === 'reload') && onRetry && (
          <Button variant="outline" onClick={onRetry}>
            Try again
          </Button>
        )}
        {described.action === 'go-home' && (
          <Button variant="outline" asChild>
            <Link to="/projects">Back to projects</Link>
          </Button>
        )}
        {described.action === 'sign-in' && (
          <Button variant="outline" asChild>
            <Link to="/login">Sign in</Link>
          </Button>
        )}
      </div>
      {described.requestId && (
        <p className="text-xs text-muted-foreground">
          Request ID: {described.requestId}
        </p>
      )}
    </div>
  );
}
