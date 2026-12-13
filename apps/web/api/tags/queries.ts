'use client';

import type { TagPageQuery } from '@agentrail/contracts';
import { useQuery } from '@tanstack/react-query';
import { TABLE_PAGE_STALE_MS, useTablePage } from '../table-page';
import { useWorkspaceScope } from '../workspace-scope';
import { tagKeys } from './keys';
import { listAllTags, listTags } from './requests';

// The page of the Tags table on screen.
export function useTagPage(query: TagPageQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useTablePage({
    queryKey: tagKeys.page(scope, query),
    enabled,
    read: (signal) => listTags(api, scope.workspaceId, query, signal),
  });
}

export function useAllTags() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: tagKeys.complete(scope),
    enabled,
    queryFn: ({ signal }) => listAllTags(api, scope.workspaceId, signal),
    staleTime: TABLE_PAGE_STALE_MS,
    refetchOnWindowFocus: false,
  });
}
