import {
  feedbackProjectCreateRequestSchema,
  feedbackProjectDeletionResponseSchema,
  feedbackProjectPageSchema,
  type FeedbackProjectPageQuery,
  feedbackProjectSchema,
  feedbackProjectStatusRequestSchema,
  feedbackProjectUpdateRequestSchema,
  feedbackPlacementCreateRequestSchema,
  feedbackPlacementListResponseSchema,
  feedbackPlacementRemovalResponseSchema,
  feedbackPlacementSchema,
  feedbackReportListResponseSchema,
  feedbackSigningSecretCreatedSchema,
  feedbackSigningSecretListResponseSchema,
  feedbackSigningSecretRevocationResponseSchema,
  type FeedbackProjectCreateRequest,
  type FeedbackProjectStatus,
  type FeedbackProjectUpdateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery } from '../table-page';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/feedback-projects`;
}

function projectPath(workspaceId: string, projectId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(projectId)}`;
}

function page(limit: number, cursor: string) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  return query.toString();
}

// One numbered page of the workspace's projects the search and status match.
export const listFeedbackProjects = (
  api: Api,
  workspaceId: string,
  input: FeedbackProjectPageQuery,
  signal: AbortSignal,
) => {
  const query = pageQuery(input.page, input.pageSize);
  if (input.q) query.set('q', input.q);
  if (input.status) query.set('status', input.status);
  if (input.surface) query.set('surface', input.surface);
  return api(
    `${basePath(workspaceId)}?${query.toString()}`,
    feedbackProjectPageSchema,
    { signal },
  );
};

export const getFeedbackProject = (
  api: Api,
  workspaceId: string,
  projectId: string,
  signal: AbortSignal,
) =>
  api(projectPath(workspaceId, projectId), feedbackProjectSchema, { signal });

export const createFeedbackProject = (
  api: Api,
  workspaceId: string,
  input: FeedbackProjectCreateRequest,
) =>
  api(basePath(workspaceId), feedbackProjectSchema, {
    method: 'POST',
    body: feedbackProjectCreateRequestSchema.parse(input),
  });

export const updateFeedbackProject = (
  api: Api,
  workspaceId: string,
  projectId: string,
  input: FeedbackProjectUpdateRequest,
) =>
  api(projectPath(workspaceId, projectId), feedbackProjectSchema, {
    method: 'PATCH',
    body: feedbackProjectUpdateRequestSchema.parse(input),
  });

export const setFeedbackProjectStatus = (
  api: Api,
  workspaceId: string,
  projectId: string,
  status: FeedbackProjectStatus,
) =>
  api(`${projectPath(workspaceId, projectId)}/status`, feedbackProjectSchema, {
    method: 'PUT',
    body: feedbackProjectStatusRequestSchema.parse({ status }),
  });

export const deleteFeedbackProject = (
  api: Api,
  workspaceId: string,
  projectId: string,
) =>
  api(
    projectPath(workspaceId, projectId),
    feedbackProjectDeletionResponseSchema,
    {
      method: 'DELETE',
    },
  );

export const listFeedbackReports = (
  api: Api,
  workspaceId: string,
  projectId: string,
  limit: number,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/reports?${page(limit, cursor)}`,
    feedbackReportListResponseSchema,
    { signal },
  );

export const listFeedbackSigningSecrets = (
  api: Api,
  workspaceId: string,
  projectId: string,
  signal: AbortSignal,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/signing-secrets`,
    feedbackSigningSecretListResponseSchema,
    { signal },
  );

export const createFeedbackSigningSecret = (
  api: Api,
  workspaceId: string,
  projectId: string,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/signing-secrets`,
    feedbackSigningSecretCreatedSchema,
    { method: 'POST' },
  );

export const revokeFeedbackSigningSecret = (
  api: Api,
  workspaceId: string,
  projectId: string,
  secretId: string,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/signing-secrets/${encodeURIComponent(secretId)}`,
    feedbackSigningSecretRevocationResponseSchema,
    { method: 'DELETE' },
  );

export const listFeedbackPlacements = (
  api: Api,
  workspaceId: string,
  projectId: string,
  signal: AbortSignal,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/placements`,
    feedbackPlacementListResponseSchema,
    { signal },
  );

export const createFeedbackPlacement = (
  api: Api,
  workspaceId: string,
  projectId: string,
  label: string,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/placements`,
    feedbackPlacementSchema,
    {
      method: 'POST',
      body: feedbackPlacementCreateRequestSchema.parse({ label }),
    },
  );

export const removeFeedbackPlacement = (
  api: Api,
  workspaceId: string,
  projectId: string,
  placementId: string,
) =>
  api(
    `${projectPath(workspaceId, projectId)}/placements/${encodeURIComponent(placementId)}`,
    feedbackPlacementRemovalResponseSchema,
    { method: 'DELETE' },
  );
