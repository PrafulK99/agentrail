import type { Metadata } from 'next';
import Link from 'next/link';

import { ErrorState } from '@agentrail/ui/components/error-state';
import { Button } from '@agentrail/ui/components/button';

import { foundationCopy } from '../copy/foundation';
import { RaccoonIllustration } from '../components/feedback/raccoon-illustration';
import { EntryLayout } from '../components/layout/entry-layout';
import { routes } from '../lib/routes';

export const metadata: Metadata = {
  title: foundationCopy.notFound.title,
  description: foundationCopy.notFound.description,
};

export default function NotFound() {
  return (
    <EntryLayout>
      <ErrorState
        illustration={<RaccoonIllustration />}
        title={foundationCopy.notFound.title}
        description={foundationCopy.notFound.description}
        code="404"
        actions={
          <Button size="sm" asChild>
            <Link href={routes.home}>{foundationCopy.actions.home}</Link>
          </Button>
        }
      />
    </EntryLayout>
  );
}
