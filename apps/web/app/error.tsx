'use client';

import Link from 'next/link';

import { ErrorState } from '@agentrail/ui/components/error-state';
import { Button } from '@agentrail/ui/components/button';

import { foundationCopy } from '../copy/foundation';
import { RaccoonIllustration } from '../components/feedback/raccoon-illustration';
import { EntryLayout } from '../components/layout/entry-layout';
import { routes } from '../lib/routes';

export default function ErrorPage({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <EntryLayout>
      <ErrorState
        illustration={<RaccoonIllustration />}
        title={foundationCopy.routeError.title}
        description={foundationCopy.routeError.description}
        actions={
          <>
            <Button size="sm" asChild variant="secondary" className="mr-auto">
              <Link href={routes.home}>{foundationCopy.actions.home}</Link>
            </Button>
            <Button size="sm" onClick={retry}>
              {foundationCopy.actions.retry}
            </Button>
          </>
        }
      />
    </EntryLayout>
  );
}
