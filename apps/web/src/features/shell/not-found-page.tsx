import { Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';

export function NotFoundPage() {
  return (
    <EmptyState
      icon={Compass}
      title="Page not found"
      description="The link may be broken, or the page may have moved."
      action={
        <Button asChild>
          <Link to="/projects">Go to projects</Link>
        </Button>
      }
    />
  );
}
