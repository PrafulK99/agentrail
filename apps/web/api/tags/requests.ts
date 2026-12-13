import {
  tagCreateRequestSchema,
  tagDeletionResponseSchema,
  tagPageSchema,
  tagSchema,
  tagUpdateRequestSchema,
  type TagCreateRequest,
  type TagListItem,
  type TagPageQuery,
  type TagUpdateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery, readEveryPage } from '../table-page';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/tags`;
}

function tagPath(workspaceId: string, tagId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(tagId)}`;
}

// One numbered page of the Tags table, in the order and group it asks for.
export const listTags = (
  api: Api,
  workspaceId: string,
  input: TagPageQuery,
  signal: AbortSignal,
) => {
  const query = pageQuery(input.page, input.pageSize);
  query.set('sort', input.sort);
  if (input.group !== undefined) query.set('group', input.group);
  return api(`${basePath(workspaceId)}?${query.toString()}`, tagPageSchema, {
    signal,
  });
};

// Filters, the assignment checklist and the Tags page's groups need every
// tag, so this reads every page rather than showing a page of choices.
export function listAllTags(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
): Promise<TagListItem[]> {
  return readEveryPage((page, pageSize) =>
    listTags(api, workspaceId, { page, pageSize, sort: 'name' }, signal),
  );
}

export const createTag = (
  api: Api,
  workspaceId: string,
  input: TagCreateRequest,
) =>
  api(basePath(workspaceId), tagSchema, {
    method: 'POST',
    body: tagCreateRequestSchema.parse(input),
  });

export const updateTag = (
  api: Api,
  workspaceId: string,
  tagId: string,
  input: TagUpdateRequest,
) =>
  api(tagPath(workspaceId, tagId), tagSchema, {
    method: 'PATCH',
    body: tagUpdateRequestSchema.parse(input),
  });

export const deleteTag = (api: Api, workspaceId: string, tagId: string) =>
  api(tagPath(workspaceId, tagId), tagDeletionResponseSchema, {
    method: 'DELETE',
  });
