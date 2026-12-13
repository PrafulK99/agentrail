'use client';

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@agentrail/ui/components/alert';
import { Hourglass } from 'lucide-react';
import { useLatestConnectionCallback } from '../../api/integrations/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { integrationsCopy as copy } from './copy';

// How the last return from a vendor ended, when it did not simply connect:
// that one is announced by a toast. Setup and Integrations both render it,
// because a refused callback returns there. Every page in
// INTEGRATION_RETURN_TARGETS must render it too: a GitHub non-owner's
// install request returns there, and without it the page says nothing.
export function CallbackNotice() {
  const callback = useLatestConnectionCallback();
  if (!callback) return null;
  if (callback.status === 'error') {
    return (
      <RequestError
        error={callback.error}
        message={writeErrorMessage(callback.error)}
      />
    );
  }
  if (callback.outcome?.result !== 'awaiting_owner_approval') return null;
  return (
    <Alert role="status">
      <Hourglass aria-hidden="true" />
      <AlertTitle>{copy.awaitingOwnerTitle}</AlertTitle>
      <AlertDescription>{copy.awaitingOwnerDescription}</AlertDescription>
    </Alert>
  );
}
