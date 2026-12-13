'use client';

import { RotateCcw } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { PageLoading } from '../../components/feedback/page-loading';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { readFailure } from '../../lib/api-error-message';
import { RaccoonIllustration } from '../../components/feedback/raccoon-illustration';
import { ReauthenticateButton } from '../auth/reauthenticate-button';
import { topicCopy as copy } from './copy';

export function TopicsLoading() {
  return <PageLoading label={copy.loading} presentation="table" />;
}

export function TopicsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <EmptyState
      role="alert"
      className="mx-auto min-h-[362px] max-w-[600px] py-16"
      illustration={<RaccoonIllustration />}
      title={copy.unavailable}
      description={readFailure(error, copy.unavailableDetail)}
      action={
        signedOut ? (
          <ReauthenticateButton />
        ) : (
          <Button type="button" variant="secondary" onClick={retry}>
            <RotateCcw aria-hidden="true" />
            {apiCopy.retry}
          </Button>
        )
      }
    />
  );
}

export function TopicsEmpty({
  admin,
  onAdd,
}: {
  admin: boolean;
  onAdd: (button: HTMLButtonElement) => void;
}) {
  return (
    <EmptyState
      className="min-h-[362px] py-10"
      illustration={<RaccoonIllustration />}
      title={copy.empty}
      description={admin ? copy.emptyAdmin : copy.emptyMember}
      action={
        admin ? (
          <Button
            type="button"
            size="sm"
            onClick={(event) => onAdd(event.currentTarget)}
          >
            {copy.add}
          </Button>
        ) : undefined
      }
    />
  );
}
