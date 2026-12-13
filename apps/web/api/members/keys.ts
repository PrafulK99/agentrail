import type { OrganizationPeopleQuery } from '@agentrail/contracts';
export const memberKeys = {
  all: ['members'] as const,
  list: (userId: string | undefined, orgId: string, workspaceId: string) =>
    [...memberKeys.all, userId, orgId, workspaceId] as const,
  // A page of the people table; members and invitations change it, so it
  // sits under both.
  people: (
    userId: string | undefined,
    orgId: string,
    workspaceId: string,
    query: OrganizationPeopleQuery,
  ) =>
    [...memberKeys.list(userId, orgId, workspaceId), 'people', query] as const,
  leaveEligibility: (
    userId: string | undefined,
    orgId: string,
    workspaceId: string,
  ) =>
    [
      ...memberKeys.list(userId, orgId, workspaceId),
      'leave-eligibility',
    ] as const,
};
