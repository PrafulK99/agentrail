'use client';
import { useQuery } from '@tanstack/react-query';
import { useSession } from '@agentrail/web-auth';
import type { OrganizationMemberSummary } from '@agentrail/contracts';
import { useOrganization } from '../../lib/organization-context';
import { useApi } from '../../lib/auth/use-api';
import { memberKeys } from './keys';
import { getMembers } from './requests';

export function useLeaveEligibilityMembers() {
  const { organization, workspace, role } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  return useQuery({
    queryKey: memberKeys.leaveEligibility(
      user?.id,
      organization.id,
      workspace.id,
    ),
    enabled: Boolean(user) && role === 'admin',
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: async ({ signal }) => {
      const members: OrganizationMemberSummary[] = [];
      const seen = new Set<string>();
      let cursor = '';
      do {
        // Publish only the complete roster; a partial page cannot establish this restriction.
        const page = await getMembers(api, organization.id, cursor, signal);
        members.push(...page.items);
        if (page.nextCursor === null) return members;
        if (seen.has(page.nextCursor))
          throw new Error('Repeated membership cursor');
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
      } while (!signal.aborted);
      throw new DOMException('Aborted', 'AbortError');
    },
  });
}
