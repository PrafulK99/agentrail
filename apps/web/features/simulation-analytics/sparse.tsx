import Link from 'next/link';
import { Button } from '@agentrail/ui/components/button';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { routes } from '../../lib/routes';
import { analyticsScreenCopy as copy } from './screen-copy';

/** No simulation run in the range: the one action that fills the page. */
export function NoRuns() {
  return (
    <EmptyState
      className="min-h-[280px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.emptyTitle}
      action={
        <Button asChild>
          <Link href={routes.workflows}>{copy.runWorkflow}</Link>
        </Button>
      }
    />
  );
}
