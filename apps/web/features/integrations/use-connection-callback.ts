'use client';

import { useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  integrationCallbackRequestSchema,
  type IntegrationProvider,
} from '@agentrail/contracts';
import { toast } from '@agentrail/ui/components/sonner';
import { useCompleteConnection } from '../../api/integrations/mutations';
import { hasBlockingQueryError } from '../../api/query-state';
import { useSetupProgress } from '../../api/setup/queries';
import { connectionReturn } from '../setup/stage';
import { integrationsCopy as copy } from './copy';

/**
 * The vendor's link back to Agentrail. What it carries is read once, after
 * setup progress is known, and taken off the address before anything is
 * posted, so the code never stays in history and a refresh cannot post it
 * again. The page then waits for the API's answer: a connect link that named
 * a page to return to gets it back in that answer, from the signed state,
 * and goes there. Otherwise, or when the API refuses, no onboarding row
 * returns to the tools screen and a row returns to Integrations, where the
 * refusal is shown. An unreadable step leaves the query in place.
 */
export function useConnectionCallback(provider: IntegrationProvider): {
  posted: boolean;
} {
  const params = useSearchParams();
  const router = useRouter();
  const vendor = copy.vendors[provider];
  const progress = useSetupProgress();
  const complete = useCompleteConnection(() =>
    toast.success(copy.callbackConnected(vendor)),
  );
  const { mutate } = complete;
  const unreadable = hasBlockingQueryError(progress);
  const fallback = connectionReturn(
    progress.isPending || unreadable ? undefined : progress.data,
  );
  // React runs a mounting effect twice in development; the code is posted
  // once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || fallback === null) return;
    started.current = true;
    const callback = integrationCallbackRequestSchema.safeParse({
      state: params.get('state') ?? undefined,
      code: params.get('code') ?? undefined,
      installationId: params.get('installation_id') ?? undefined,
      setupAction: params.get('setup_action') ?? undefined,
    });
    window.history.replaceState(null, '', window.location.pathname);
    if (!callback.success) {
      toast.error(copy.linkIncomplete(vendor));
      router.replace(fallback);
      return;
    }
    mutate(
      { provider, callback: callback.data },
      { onSettled: (outcome) => router.replace(outcome?.returnTo ?? fallback) },
    );
  }, [fallback, mutate, params, provider, router, vendor]);
  // Posted and not yet gone: the page says so until it leaves.
  return { posted: !complete.isIdle };
}
