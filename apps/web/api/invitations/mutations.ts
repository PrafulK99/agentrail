'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/auth/use-api';
import { memberKeys } from '../members/keys';
import { settingsOverviewKeys } from '../settings-overview/keys';
import { useConfirmedRefresh } from '../commands/use-confirmed-refresh';
import type { InvitationCreateRequest } from '@agentrail/contracts';
import { useCommand } from '../commands/use-command';
import { invitationKeys } from './keys';
import { contextKeys } from '../context/keys';
import {
  createInvitation,
  changeInvitation,
  acceptInvitation,
  getInvitationLink,
  type InvitationAction,
} from './requests';
export function useCreateInvitationMutation(orgId: string) {
  const { execute, ...state } = useCommand('until-terminal');
  const cache = useQueryClient();
  return {
    ...state,
    submit: (values: InvitationCreateRequest) =>
      createInvitation(execute, orgId, values),
    refresh: () => {
      // Read failures belong to the table query, not the completed invitation form.
      void cache.invalidateQueries({ queryKey: memberKeys.all });
      void cache.invalidateQueries({ queryKey: settingsOverviewKeys.prefix });
    },
  };
}
export function useChangeInvitationMutation(
  orgId: string,
  invitationId: string,
  action: InvitationAction,
) {
  const { execute, ...state } = useCommand();
  const completion = useConfirmedRefresh<
    NonNullable<Awaited<ReturnType<typeof changeInvitation>>>
  >([
    invitationKeys.personal,
    memberKeys.all,
    settingsOverviewKeys.prefix,
    contextKeys.identity,
  ]);
  async function submit() {
    if (completion.hasConfirmed()) return;
    const result = await changeInvitation(execute, orgId, invitationId, action);
    if (result) return completion.confirm(result);
  }
  return {
    ...state,
    busy: state.busy || completion.refreshing,
    awaitingRefresh: completion.awaitingRefresh,
    refreshError: completion.refreshError,
    retryRefresh: completion.retryRefresh,
    submit,
  };
}
export function useAcceptInvitationMutation() {
  const { execute, ...state } = useCommand();
  return {
    ...state,
    submit: (token: string) => acceptInvitation(execute, token),
  };
}

// The acceptance link of a pending invitation, read when someone asks to copy
// it. It is never kept: the mutation is dropped as soon as it settles.
export function useInvitationLinkMutation(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (invitationId: string) =>
      getInvitationLink(api, orgId, invitationId),
    gcTime: 0,
  });
}

export type { InvitationAction } from './requests';
