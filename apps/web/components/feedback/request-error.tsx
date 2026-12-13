import { RotateCcw, CircleAlert } from 'lucide-react';
import { Button } from '@agentrail/ui/components/button';
import { Alert, AlertDescription } from '@agentrail/ui/components/alert';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { errorMessage } from '../../lib/api-error-message';
import { RaccoonIllustration } from './raccoon-illustration';
import { ReauthenticateButton } from '../../features/auth/reauthenticate-button';
export function RequestError({
  error,
  retry,
  message,
  presentation = 'inline',
  id,
  retryLabel = apiCopy.retry,
}: {
  error: unknown;
  message?: string;
  retry?: () => void;
  presentation?: 'blocking' | 'refresh' | 'inline';
  id?: string;
  retryLabel?: string;
}) {
  const text = message ?? errorMessage(error);
  if (presentation === 'blocking') {
    return (
      <EmptyState
        id={id}
        role="alert"
        className="min-h-[280px] py-10"
        illustration={<RaccoonIllustration />}
        title={text}
        action={
          error instanceof ApiError && error.status === 401 ? (
            <ReauthenticateButton />
          ) : retry ? (
            <Button type="button" variant="secondary" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              {retryLabel}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return (
    <Alert id={id} variant="error" data-presentation={presentation}>
      <CircleAlert aria-hidden="true" />
      <AlertDescription>
        <p>{text}</p>
        {error instanceof ApiError && error.status === 401 ? (
          <ReauthenticateButton />
        ) : retry ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="self-start"
            onClick={retry}
          >
            {retryLabel}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
