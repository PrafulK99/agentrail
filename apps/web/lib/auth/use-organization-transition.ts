'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useAccessToken, useSession } from '@agentrail/web-auth';
import { switchOrganization } from './organization-actions';
import { routes } from '../routes';
import { readSessionIdentity } from './actions';
import { tokenMatchesSession } from './token-identity';
import {
  blockSession,
  notifySessionChange,
  resumeSession,
  retireSession,
  sessionChannel,
} from './session-events';

export function useOrganizationTransition() {
  const cache = useQueryClient();
  const router = useRouter();
  const { getAuth } = useSession();
  const { refresh } = useAccessToken();
  const started = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function switchTo(
    id: string,
    destination:
      | typeof routes.productHome
      | typeof routes.onboarding
      | typeof routes.completeInvitation
      | typeof routes.resumeConnect = routes.productHome,
  ) {
    if (started.current) return;
    started.current = true;
    setPending(true);
    setError(undefined);
    blockSession();
    try {
      await cache.cancelQueries();
      const result = await navigator.locks.request(sessionChannel, () =>
        switchOrganization(id),
      );
      cache.clear();
      if (!result.ok) {
        setError(result.message);
        retireSession();
        return;
      }
      if (result.changed) notifySessionChange('organization-changed');
      // Both onboarding steps are this page. Adopting the rotated session
      // shows the tools step; replacing the document would reload it.
      if (destination === routes.onboarding) {
        const token = await refresh();
        await getAuth({ ensureSignedIn: true });
        const identity = await readSessionIdentity();
        if (
          !token ||
          !identity.userId ||
          !tokenMatchesSession(token, {
            userId: identity.userId,
            sessionId: identity.sessionId,
            organizationId: identity.organizationId,
          })
        ) {
          retireSession();
          return;
        }
        router.replace(destination);
        resumeSession();
        return;
      }
      window.location.replace(destination);
    } catch (error) {
      // Any failure, a defect included, leaves the organization unknown, so the
      // session ends; the browser's own error reporting still sees it.
      cache.clear();
      retireSession();
      reportError(error);
    }
  }
  return { switchTo, pending, error };
}
