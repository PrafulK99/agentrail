'use client';
import { useSession } from '@agentrail/web-auth';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { inviteCodeKeys } from './keys';
import { getInviteRequest, getMyInviteCode } from './requests';

export function useInviteRequest() {
  const api = useApi();
  const { user } = useSession();
  return useQuery({
    queryKey: inviteCodeKeys.request(user?.id),
    enabled: Boolean(user),
    queryFn: ({ signal }) => getInviteRequest(api, signal),
  });
}

export function useMyInviteCode() {
  const api = useApi();
  const { user } = useSession();
  return useQuery({
    queryKey: inviteCodeKeys.mine(user?.id),
    enabled: Boolean(user),
    queryFn: ({ signal }) => getMyInviteCode(api, signal),
  });
}
