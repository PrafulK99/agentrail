'use client';
import { useConfirmedRefresh } from '../commands/use-confirmed-refresh';
import { useCommand } from '../commands/use-command';
import { memberKeys } from './keys';
import { contextKeys } from '../context/keys';
import { settingsOverviewKeys } from '../settings-overview/keys';
import { changeMember, type MemberAction } from './requests';
export function useChangeMemberMutation(
  orgId: string,
  memberId: string,
  self: boolean,
) {
  const { execute, ...state } = useCommand();
  const completion = useConfirmedRefresh<
    NonNullable<Awaited<ReturnType<typeof changeMember>>>
  >([memberKeys.all, settingsOverviewKeys.prefix, contextKeys.current]);
  async function submit(action: MemberAction) {
    if (completion.hasConfirmed()) return;
    const result = await changeMember(execute, orgId, memberId, action);
    if (!result || self) return result;
    return completion.confirm(result);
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

export type { MemberAction } from './requests';
