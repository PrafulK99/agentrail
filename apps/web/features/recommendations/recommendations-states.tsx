import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { recommendationsCopy as copy } from './copy';

export function RecommendationsError({
  retry,
  title = copy.error.title,
  message = copy.error.description,
}: {
  retry: () => void;
  title?: string;
  message?: string;
}) {
  return (
    <EmptyState
      role="alert"
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={title}
      description={message}
      action={
        <Button type="button" variant="secondary" onClick={retry}>
          <RotateCcw aria-hidden="true" />
          {copy.error.retry}
        </Button>
      }
    />
  );
}

export function RecommendationsPageError({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1280px] min-w-0">{children}</div>
  );
}
