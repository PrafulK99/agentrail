import {
  organizationMemberListResponseSchema,
  organizationMembershipMutationResponseSchema,
  organizationPeopleResponseSchema,
  type OrganizationPeopleQuery,
} from '@agentrail/contracts';
import type { Api } from '../client';
import type { CommandExecutor } from '../commands/use-command';
export type MemberAction = 'admin' | 'member' | 'remove';
export const getMembers = (
  api: Api,
  orgId: string,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/organizations/${orgId}/memberships${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    organizationMemberListResponseSchema,
    { signal },
  );
// One page of the people table: members and the invitations this person may
// see, searched, filtered, sorted and paged by the API.
export const getPeople = (
  api: Api,
  orgId: string,
  query: OrganizationPeopleQuery,
  signal: AbortSignal,
) => {
  const params = new URLSearchParams({
    status: query.status,
    sort: query.sort,
    limit: String(query.limit),
  });
  if (query.q) params.set('q', query.q);
  if (query.cursor) params.set('cursor', query.cursor);
  return api(
    `/v1/organizations/${encodeURIComponent(orgId)}/people?${params.toString()}`,
    organizationPeopleResponseSchema,
    { signal },
  );
};
export const changeMember = (
  execute: CommandExecutor,
  orgId: string,
  memberId: string,
  action: MemberAction,
) =>
  execute(
    `/v1/organizations/${orgId}/memberships/${memberId}`,
    organizationMembershipMutationResponseSchema,
    action === 'remove'
      ? { method: 'DELETE' }
      : { method: 'PATCH', body: { role: action } },
  );
