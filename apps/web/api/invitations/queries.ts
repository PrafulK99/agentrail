'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSession } from '@agentrail/web-auth';
import { useApi } from '../../lib/auth/use-api';
import { useIdentity } from '../context/queries';
import { invitationKeys } from './keys';
import { getPersonalInvitations } from './requests';
export function usePersonalInvitations() {
  const { user } = useSession();
  const identity = useIdentity();
  const api = useApi();
  const query = useInfiniteQuery({
    queryKey: invitationKeys.personalList(user?.id),
    enabled: Boolean(identity.data),
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      getPersonalInvitations(api, pageParam, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  return { query, identity };
}
