'use client';

import { useEffect } from 'react';
import { useSession } from '@agentrail/web-auth';
import posthog from 'posthog-js';

/**
 * Ties the signed-in user to PostHog when analytics are configured. A
 * signed-out visit keeps its anonymous id, unless that id is still a
 * previous user left behind by a session that ended without sign-out.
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
    const distinctId = posthog.get_distinct_id();
    if (distinctId.startsWith('user_') || distinctId.startsWith('luser_'))
      posthog.reset();
  }, [email, organizationId, userId]);
  return null;
}
