import {
  agentAccessSchema,
  agentSetupSchema,
  connectedAppDisconnectResponseSchema,
  connectedAppListResponseSchema,
} from '@agentrail/contracts';
import type { Api } from '../client';

function connectionsPath(orgId: string) {
  return `/v1/organizations/${encodeURIComponent(orgId)}/connected-apps`;
}

export const getAgentSetup = (api: Api, signal: AbortSignal) =>
  api('/v1/agent-setup', agentSetupSchema, { signal });

export const getAgentAccess = (api: Api, orgId: string, signal: AbortSignal) =>
  api(
    `/v1/organizations/${encodeURIComponent(orgId)}/agent-access`,
    agentAccessSchema,
    { signal },
  );

// `mine`: this is the person's own page, so an Admin sees their own here too.
export const listMyConnectedApps = (
  api: Api,
  orgId: string,
  cursor: string,
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ mine: 'true' });
  if (cursor) query.set('cursor', cursor);
  return api(
    `${connectionsPath(orgId)}?${query.toString()}`,
    connectedAppListResponseSchema,
    { signal },
  );
};

export const disconnectConnectedApp = (
  api: Api,
  orgId: string,
  connectedAppId: string,
) =>
  api(
    `${connectionsPath(orgId)}/${encodeURIComponent(connectedAppId)}`,
    connectedAppDisconnectResponseSchema,
    { method: 'DELETE' },
  );
