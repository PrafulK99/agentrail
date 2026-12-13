import {
  brandVaultCompetitorCreateRequestSchema,
  brandVaultCompetitorCreateResponseSchema,
  brandVaultCompetitorDomainRequestSchema,
  brandVaultCompetitorDomainResponseSchema,
  brandVaultFactCreateRequestSchema,
  brandVaultFactDeletionResponseSchema,
  brandVaultFactEditRequestSchema,
  brandVaultFactSchema,
  brandVaultFactSourcesResponseSchema,
  brandVaultResearchRequestResponseSchema,
  brandVaultResearchResponseSchema,
  brandVaultResponseSchema,
  type BrandVaultCompetitorCreateRequest,
  type BrandVaultCompetitorDomainRequest,
  type BrandVaultFactCreateRequest,
  type BrandVaultFactEditRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';

export function vaultPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/brand-vault`;
}
export const getVault = (api: Api, workspaceId: string, signal: AbortSignal) =>
  api(vaultPath(workspaceId), brandVaultResponseSchema, { signal });
export const getResearch = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${vaultPath(workspaceId)}/research`, brandVaultResearchResponseSchema, {
    signal,
  });
export const getSources = (
  api: Api,
  workspaceId: string,
  factId: string,
  signal: AbortSignal,
) =>
  api(
    `${vaultPath(workspaceId)}/facts/${encodeURIComponent(factId)}/sources`,
    brandVaultFactSourcesResponseSchema,
    { signal },
  );
export const addFact = (
  api: Api,
  workspaceId: string,
  input: BrandVaultFactCreateRequest,
) =>
  api(`${vaultPath(workspaceId)}/facts`, brandVaultFactSchema, {
    method: 'POST',
    body: brandVaultFactCreateRequestSchema.parse(input),
  });
const factPath = (workspaceId: string, factId: string) =>
  `${vaultPath(workspaceId)}/facts/${encodeURIComponent(factId)}`;
// The new value replaces the old one, which is deleted.
export const editFact = (
  api: Api,
  workspaceId: string,
  factId: string,
  input: BrandVaultFactEditRequest,
) =>
  api(factPath(workspaceId, factId), brandVaultFactSchema, {
    method: 'PATCH',
    body: brandVaultFactEditRequestSchema.parse(input),
  });
export const deleteFact = (api: Api, workspaceId: string, factId: string) =>
  api(factPath(workspaceId, factId), brandVaultFactDeletionResponseSchema, {
    method: 'DELETE',
  });
export const addCompetitor = (
  api: Api,
  workspaceId: string,
  input: BrandVaultCompetitorCreateRequest,
) =>
  api(
    `${vaultPath(workspaceId)}/competitors`,
    brandVaultCompetitorCreateResponseSchema,
    {
      method: 'POST',
      body: brandVaultCompetitorCreateRequestSchema.parse(input),
    },
  );
export const changeCompetitorDomain = (
  api: Api,
  workspaceId: string,
  entityId: string,
  input: BrandVaultCompetitorDomainRequest,
) =>
  api(
    `${vaultPath(workspaceId)}/entities/${encodeURIComponent(entityId)}`,
    brandVaultCompetitorDomainResponseSchema,
    {
      method: 'PATCH',
      body: brandVaultCompetitorDomainRequestSchema.parse(input),
    },
  );
export const requestResearch = (api: Api, workspaceId: string) =>
  api(
    `${vaultPath(workspaceId)}/research`,
    brandVaultResearchRequestResponseSchema,
    { method: 'POST' },
  );
