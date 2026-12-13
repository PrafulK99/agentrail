import {
  integrationCallbackResultSchema,
  integrationConnectionListSchema,
  integrationConnectionSchema,
  integrationConnectLinkSchema,
  type IntegrationCallbackRequest,
  type IntegrationProvider,
  type IntegrationReturnTo,
} from '@agentrail/contracts';
import type { Api } from '../client';

function integrationsPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/integrations`;
}

export const listIntegrations = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(integrationsPath(workspaceId), integrationConnectionListSchema, {
    signal,
  });

// The vendor page where an Admin approves Agentrail's app. With `returnTo`,
// the callback brings the Admin back to that page; the API signs it into the
// connect state. With none, the request has no body, as it always had.
export const createConnectLink = (
  api: Api,
  workspaceId: string,
  provider: IntegrationProvider,
  returnTo?: IntegrationReturnTo,
) =>
  api(
    `${integrationsPath(workspaceId)}/${provider}/connect-link`,
    integrationConnectLinkSchema,
    returnTo === undefined
      ? { method: 'POST' }
      : { method: 'POST', body: { returnTo } },
  );

export const completeConnection = (
  api: Api,
  workspaceId: string,
  provider: IntegrationProvider,
  callback: IntegrationCallbackRequest,
) =>
  api(
    `${integrationsPath(workspaceId)}/${provider}/callback`,
    integrationCallbackResultSchema,
    { method: 'POST', body: callback },
  );

export const disconnectConnection = (
  api: Api,
  workspaceId: string,
  connectionId: string,
) =>
  api(
    `${integrationsPath(workspaceId)}/${encodeURIComponent(connectionId)}`,
    integrationConnectionSchema,
    { method: 'DELETE' },
  );
