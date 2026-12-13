import {
  apiKeyCreatedResponseSchema,
  apiKeyCreateRequestSchema,
  apiKeyListResponseSchema,
  apiKeyRevokeResponseSchema,
  type ApiKeyCreateRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`;
}

function apiKeyPath(workspaceId: string, apiKeyId: string) {
  return `${basePath(workspaceId)}/${encodeURIComponent(apiKeyId)}`;
}

export const listApiKeys = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) => api(basePath(workspaceId), apiKeyListResponseSchema, { signal });

export const createApiKey = (
  api: Api,
  workspaceId: string,
  input: ApiKeyCreateRequest,
) =>
  api(basePath(workspaceId), apiKeyCreatedResponseSchema, {
    method: 'POST',
    body: apiKeyCreateRequestSchema.parse(input),
  });

export const revokeApiKey = (api: Api, workspaceId: string, apiKeyId: string) =>
  api(apiKeyPath(workspaceId, apiKeyId), apiKeyRevokeResponseSchema, {
    method: 'DELETE',
  });
