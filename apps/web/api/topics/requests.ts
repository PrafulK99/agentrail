import {
  topicCreateRequestSchema,
  topicDeleteRequestSchema,
  topicDeletionResponseSchema,
  topicPageSchema,
  topicSchema,
  topicUpdateRequestSchema,
  type Topic,
  type TopicCreateRequest,
  type TopicDeleteRequest,
  type TopicUpdateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery, readEveryPage } from '../table-page';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/topics`;
}

function topicPath(workspaceId: string, topicId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(topicId)}`;
}

// One numbered page of the Topics table, by name.
export const listTopics = (
  api: Api,
  workspaceId: string,
  input: { page: number; pageSize: number },
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}?${pageQuery(input.page, input.pageSize).toString()}`,
    topicPageSchema,
    { signal },
  );

// Pickers and topic names need every topic, so this reads every page rather
// than showing a page of choices.
export function listAllTopics(
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
): Promise<Topic[]> {
  return readEveryPage((page, pageSize) =>
    listTopics(api, workspaceId, { page, pageSize }, signal),
  );
}

export const createTopic = (
  api: Api,
  workspaceId: string,
  input: TopicCreateRequest,
) =>
  api(basePath(workspaceId), topicSchema, {
    method: 'POST',
    body: topicCreateRequestSchema.parse(input),
  });

export const updateTopic = (
  api: Api,
  workspaceId: string,
  topicId: string,
  input: TopicUpdateRequest,
) =>
  api(topicPath(workspaceId, topicId), topicSchema, {
    method: 'PATCH',
    body: topicUpdateRequestSchema.parse(input),
  });

export const deleteTopic = (
  api: Api,
  workspaceId: string,
  topicId: string,
  input: TopicDeleteRequest,
) =>
  api(topicPath(workspaceId, topicId), topicDeletionResponseSchema, {
    method: 'DELETE',
    body: topicDeleteRequestSchema.parse(input),
  });
