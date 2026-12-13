'use client';

import { useEffect } from 'react';
import { useSession } from '@agentrail/web-auth';
import posthog from 'posthog-js';

/**
 * Ties the signed-in WorkOS user to the same PostHog project as the marketing
 * site. A signed-out visit keeps its anonymous id, unless that id is still a
 * previous WorkOS user left behind by a session that ended without sign-out.
 */
export function PostHogIdentity() {
  const { user, organizationId } = useSession();
  const userId = user?.id;
  const email = user?.email;
  useEffect(() => {
    if (!posthog.__loaded) return;
    if (userId) {
      posthog.identify(userId, {
        email,
        ...(organizationId ? { organization_id: organizationId } : {}),
      });
      return;
    }
    if (posthog.get_distinct_id().startsWith('user_')) posthog.reset();
  }, [email, organizationId, userId]);
  return null;
}
