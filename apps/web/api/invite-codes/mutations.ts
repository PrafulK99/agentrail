'use client';
import { useSession } from '@agentrail/web-auth';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { contextKeys } from '../context/keys';
import { inviteCodeKeys } from './keys';
import {
  createMyInviteCode,
  redeemInviteCode,
  requestInvite,
} from './requests';

// Let in, the person's bootstrap now says they may create an organization.
export function useRedeemInviteCode() {
  const api = useApi();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => redeemInviteCode(api, code),
    onSuccess: () =>
      cache.invalidateQueries({ queryKey: contextKeys.identity }),
  });
}

export function useRequestInvite() {
  const api = useApi();
  const { user } = useSession();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => requestInvite(api),
    onSuccess: (state) =>
      cache.setQueryData(inviteCodeKeys.request(user?.id), state),
  });
}

export function useCreateMyInviteCode() {
  const api = useApi();
  const { user } = useSession();
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => createMyInviteCode(api),
    onSuccess: (inviteCode) =>
      cache.setQueryData(inviteCodeKeys.mine(user?.id), { inviteCode }),
  });
}
