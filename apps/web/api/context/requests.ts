import {
  currentContextResponseSchema,
  currentUserOrganizationListResponseSchema,
  identityBootstrapResponseSchema,
  organizationSwitchPreparationResponseSchema,
} from '@agentrail/contracts';
import type { Api } from '../client';
// `signal` is the query's in the browser; a server render has none.
export const getIdentity = (api: Api, signal?: AbortSignal) =>
  api('/v1/auth/bootstrap', identityBootstrapResponseSchema, {
    method: 'POST',
    ...(signal ? { signal } : {}),
  });
export const getCurrentContext = (api: Api, signal?: AbortSignal) =>
  api('/v1/me/context', currentContextResponseSchema, signal ? { signal } : {});
export const getOrganizations = (
  api: Api,
  cursor: string,
  signal: AbortSignal,
) =>
  api(
    `/v1/me/organizations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    currentUserOrganizationListResponseSchema,
    { signal },
  );
export const prepareOrganizationSwitch = (api: Api, targetOrgId: string) =>
  api(
    '/v1/organization-switches/prepare',
    organizationSwitchPreparationResponseSchema,
    { method: 'POST', body: { targetOrgId } },
  );
export const validateOrganizationSwitch = (
  api: Api,
  targetOrgId: string,
  preferredWorkspaceId: string,
) =>
  api('/v1/organization-switches/validate', currentContextResponseSchema, {
    method: 'POST',
    body: { targetOrgId, preferredWorkspaceId },
  });
