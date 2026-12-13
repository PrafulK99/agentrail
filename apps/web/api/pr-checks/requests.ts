import {
  prCheckDetailSchema,
  prCheckFileDraftSchema,
  prCheckListResponseSchema,
  type PrCheckSummary,
} from '@agentrail/contracts';
import type { Api } from '../client';
import type { PrCheckFilters } from './keys';
function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/pr-checks`;
}
export function listPrChecks(
  api: Api,
  workspaceId: string,
  filters: PrCheckFilters,
  cursor: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  if (filters.conclusion) query.set('conclusion', filters.conclusion);
  if (filters.repository) query.set('repository', filters.repository);
  return api(
    `${basePath(workspaceId)}?${query.toString()}`,
    prCheckListResponseSchema,
    { signal },
  );
}
// The page's chart counts the checks opened since `since`. The list is newest
// first, so this follows the cursor only until a page reaches past `since`.
export async function listPrChecksSince(
  api: Api,
  workspaceId: string,
  filters: PrCheckFilters,
  since: Date,
  signal: AbortSignal,
) {
  const items: PrCheckSummary[] = [];
  const seen = new Set<string>();
  let cursor = '';
  for (;;) {
    const page = await listPrChecks(api, workspaceId, filters, cursor, signal);
    const recent = page.items.filter(
      (check) => new Date(check.checkedAt) >= since,
    );
    items.push(...recent);
    if (
      recent.length < page.items.length ||
      !page.nextCursor ||
      seen.has(page.nextCursor)
    )
      return items;
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
export function getPrCheck(
  api: Api,
  workspaceId: string,
  id: string,
  signal: AbortSignal,
) {
  return api(
    `${basePath(workspaceId)}/${encodeURIComponent(id)}`,
    prCheckDetailSchema,
    { signal },
  );
}

// The check file drafted for a repository (`owner/name`), worked out by the
// API on each read.
export function getPrCheckFileDraft(
  api: Api,
  workspaceId: string,
  repository: string,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ repository });
  return api(
    `${basePath(workspaceId)}/check-file?${query.toString()}`,
    prCheckFileDraftSchema,
    { signal },
  );
}
