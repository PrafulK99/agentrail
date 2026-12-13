'use client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { OrganizationPeopleQuery } from '@agentrail/contracts';
import { useSession } from '@agentrail/web-auth';
import { useOrganization } from '../../lib/organization-context';
import { useApi } from '../../lib/auth/use-api';
import { memberKeys } from './keys';
import { getPeople } from './requests';
// One page of the people table. The page on screen stays while the next one
// loads, so paging does not blank the table.
export function usePeoplePage(query: OrganizationPeopleQuery) {
  const { organization, workspace } = useOrganization();
  const { user } = useSession();
  const api = useApi();
  return useQuery({
    queryKey: memberKeys.people(user?.id, organization.id, workspace.id, query),
    enabled: Boolean(user),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => getPeople(api, organization.id, query, signal),
  });
}
