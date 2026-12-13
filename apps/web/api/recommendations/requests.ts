import {
  recommendationListResponseSchema,
  recommendationDetailSchema,
  recommendationsBadgeResponseSchema,
  recommendationTestStartedSchema,
  type RecommendationListQuery,
  type RecommendationStatus,
  type RecommendationSummary,
} from '@agentrail/contracts';
import type { Api } from '../client';

export type RecommendationStageFilter = NonNullable<
  RecommendationListQuery['stage']
>;
function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/recommendations`;
}
// No status: every status, as the command palette searches.
export type RecommendationListFilters = {
  status?: RecommendationStatus | undefined;
  stage?: RecommendationStageFilter | undefined;
  q?: string | undefined;
  /** Ask for each item's `hitRuns`, which only the list page shows. */
  includeHitRuns?: boolean | undefined;
};

export function listRecommendations(
  api: Api,
  workspaceId: string,
  filters: RecommendationListFilters,
  cursor: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  if (filters.status) query.set('status', filters.status);
  if (filters.stage) query.set('stage', filters.stage);
  if (filters.q) query.set('q', filters.q);
  if (filters.includeHitRuns) query.set('includeHitRuns', 'true');
  if (cursor) query.set('cursor', cursor);
  return api(
    `${basePath(workspaceId)}?${query.toString()}`,
    recommendationListResponseSchema,
    { signal },
  );
}
// The list shows every recommendation that matches, so this follows the
// cursor to the end. The server counts each facet over the whole match, so
// every page carries the same counts.
export async function listAllRecommendations(
  api: Api,
  workspaceId: string,
  filters: RecommendationListFilters,
  signal: AbortSignal,
) {
  const items: RecommendationSummary[] = [];
  const seen = new Set<string>();
  let cursor = '';
  for (;;) {
    const page = await listRecommendations(
      api,
      workspaceId,
      filters,
      cursor,
      signal,
    );
    items.push(...page.items);
    if (!page.nextCursor || seen.has(page.nextCursor))
      return { items, counts: page.counts };
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
export function getRecommendationsBadge(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) {
  return api(
    `${basePath(workspaceId)}/badge`,
    recommendationsBadgeResponseSchema,
    {
      signal,
    },
  );
}
export function getRecommendation(
  api: Api,
  workspaceId: string,
  id: string,
  signal: AbortSignal,
) {
  return api(
    `${basePath(workspaceId)}/${encodeURIComponent(id)}`,
    recommendationDetailSchema,
    { signal },
  );
}
// One click mutes: no reason is asked, so the body is empty.
export function muteRecommendation(api: Api, workspaceId: string, id: string) {
  return api(
    `${basePath(workspaceId)}/${encodeURIComponent(id)}/mute`,
    recommendationDetailSchema,
    { method: 'POST', body: {} },
  );
}
export function unmuteRecommendation(
  api: Api,
  workspaceId: string,
  id: string,
) {
  return api(
    `${basePath(workspaceId)}/${encodeURIComponent(id)}/unmute`,
    recommendationDetailSchema,
    { method: 'POST' },
  );
}

// Recheck answers 202 with the Recheck and the runs it launched.
export function recheckRecommendation(
  api: Api,
  workspaceId: string,
  id: string,
) {
  return api(
    `${basePath(workspaceId)}/${encodeURIComponent(id)}/recheck`,
    recommendationTestStartedSchema,
    { method: 'POST' },
  );
}
