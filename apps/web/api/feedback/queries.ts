'use client';

import type { FeedbackProjectPageQuery } from '@agentrail/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useTablePage } from '../table-page';
import { useWorkspaceScope } from '../workspace-scope';
import { feedbackKeys } from './keys';
import {
  getFeedbackProject,
  listFeedbackProjects,
  listFeedbackReports,
  listFeedbackPlacements,
  listFeedbackSigningSecrets,
} from './requests';

const REPORT_PAGE_SIZE = 25;

// The page of the Feedback table on screen.
export function useFeedbackProjectPage(query: FeedbackProjectPageQuery) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useTablePage({
    queryKey: feedbackKeys.page(scope, query),
    enabled,
    read: (signal) =>
      listFeedbackProjects(api, scope.workspaceId, query, signal),
  });
}

export function useFeedbackProject(projectId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: feedbackKeys.project(scope, projectId),
    enabled,
    queryFn: ({ signal }) =>
      getFeedbackProject(api, scope.workspaceId, projectId, signal),
  });
}

export function useFeedbackReportPages(projectId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useInfiniteQuery({
    queryKey: feedbackKeys.reports(scope, projectId, REPORT_PAGE_SIZE),
    enabled,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      listFeedbackReports(
        api,
        scope.workspaceId,
        projectId,
        REPORT_PAGE_SIZE,
        pageParam,
        signal,
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

// Only an Admin may list a project's secrets; a Member's screen never asks.
export function useFeedbackSigningSecrets(projectId: string, admin: boolean) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: feedbackKeys.secrets(scope, projectId),
    enabled: enabled && admin,
    queryFn: ({ signal }) =>
      listFeedbackSigningSecrets(api, scope.workspaceId, projectId, signal),
  });
}

export function useFeedbackPlacements(projectId: string) {
  const { api, scope, enabled } = useWorkspaceScope();
  return useQuery({
    queryKey: feedbackKeys.placements(scope, projectId),
    enabled,
    queryFn: ({ signal }) =>
      listFeedbackPlacements(api, scope.workspaceId, projectId, signal),
  });
}
