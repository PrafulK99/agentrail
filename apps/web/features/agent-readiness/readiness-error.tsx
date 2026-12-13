'use client';

import Link from 'next/link';
import { Button } from '@agentrail/ui/components/button';
import { ErrorState } from '@agentrail/ui/components/error-state';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { routes } from '../../lib/routes';
import { ReauthenticateButton } from '../auth/reauthenticate-button';
import { readinessErrorCopy as copy } from './copy';

// A readiness page whose record could not be read, in the shared error panel:
// the way back on the left, and a retry (or sign-in, for an expired session)
// on the right. Nothing to retry is offered for a record that is not there.
export function ReadinessError({
  title,
  description,
  error,
  retry,
}: {
  title: string;
  description: string;
  error: unknown;
  retry?: () => void;
}) {
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <div className="flex justify-center pt-16">
      <ErrorState
        title={title}
        description={description}
        illustration={<RaccoonIllustration />}
        actions={
          <>
            <Button size="sm" asChild variant="secondary" className="mr-auto">
              <Link href={routes.agentReadiness}>{copy.back}</Link>
            </Button>
            {signedOut ? (
              <ReauthenticateButton />
            ) : retry ? (
              <Button size="sm" onClick={retry}>
                {apiCopy.retry}
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}
