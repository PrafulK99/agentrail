'use client';

import { useQuery } from '@tanstack/react-query';
import { TABLE_PAGE_STALE_MS, useTablePage } from '../table-page';
import { useWorkspaceScope } from '../workspace-scope';
import { topicKeys } from './keys';
import { listAllTopics, listTopics } from './requests';

// The page of the Topics table on screen, by name.
export function useTopicPage(page: number, pageSize: number) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useTablePage({
    queryKey: topicKeys.page(scope, page, pageSize),
    enabled,
    read: (signal) =>
      listTopics(api, scope.workspaceId, { page, pageSize }, signal),
  });
}

export function useAllTopics() {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: topicKeys.complete(scope),
    enabled,
    queryFn: ({ signal }) => listAllTopics(api, scope.workspaceId, signal),
    staleTime: TABLE_PAGE_STALE_MS,
    refetchOnWindowFocus: false,
  });
}
