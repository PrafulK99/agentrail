'use client';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@agentrail/web-auth';
import { useApi } from '../../lib/auth/use-api';
import { connectKeys } from './keys';
import { getConnectRequest } from './requests';

/**
 * The pending sign-in behind the page. `ready` holds the read back until the
 * person's identity is bootstrapped: a person who has just signed up has no
 * user record before that, and the API refuses them.
 */
export function useConnectRequest(uid: string, ready: boolean) {
  const { user } = useSession();
  const api = useApi();
  return useQuery({
    queryKey: connectKeys.request(user?.id, uid),
    enabled: Boolean(user) && ready,
    queryFn: ({ signal }) => getConnectRequest(api, uid, signal),
  });
}
