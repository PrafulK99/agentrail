import { z } from 'zod';
import {
  agentReadinessComparisonSchema,
  agentReadinessEvidenceSchema,
  agentReadinessFixPromptSchema,
  agentReadinessResourceMapSchema,
  agentReadinessScanDetailSchema,
  agentReadinessScanPageSchema,
  agentReadinessScanSchema,
  agentReadinessSettingsSchema,
  type AgentReadinessSettingsRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';
import { pageQuery } from '../table-page';

function basePath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/agent-readiness`;
}

function scanPath(workspaceId: string, scanId: string) {
  return `${basePath(workspaceId)}/scans/${encodeURIComponent(scanId)}`;
}

export const getReadinessSettings = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${basePath(workspaceId)}/settings`, agentReadinessSettingsSchema, {
    signal,
  });

export const saveReadinessSettings = (
  api: Api,
  workspaceId: string,
  input: AgentReadinessSettingsRequest,
) =>
  api(`${basePath(workspaceId)}/settings`, agentReadinessSettingsSchema, {
    method: 'PUT',
    body: input,
  });

// Scan now: the API answers with the scan it started, or with the one already
// active, so a repeat never starts a second scan.
export const startReadinessScan = (api: Api, workspaceId: string) =>
  api(`${basePath(workspaceId)}/scans`, agentReadinessScanSchema, {
    method: 'POST',
  });

// One numbered page of the workspace's scans, newest first.
export const listReadinessScans = (
  api: Api,
  workspaceId: string,
  input: { page: number; pageSize: number },
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}/scans?${pageQuery(input.page, input.pageSize).toString()}`,
    agentReadinessScanPageSchema,
    { signal },
  );

export const getReadinessScan = (
  api: Api,
  workspaceId: string,
  scanId: string,
  signal: AbortSignal,
) =>
  api(scanPath(workspaceId, scanId), agentReadinessScanDetailSchema, {
    signal,
  });

/** What narrows a scan's resource map: fetched or not, and a path search. */
export type ResourceMapFilters = {
  fetched: boolean | undefined;
  q: string;
};

// One page of the map, the counts and host groups beside it. With a host,
// the rows are that host's; without one, they are every host's.
export const getReadinessResourceMap = (
  api: Api,
  workspaceId: string,
  scanId: string,
  input: ResourceMapFilters & {
    host: string | undefined;
    limit: number;
    cursor: string;
  },
  signal: AbortSignal,
) => {
  const query = new URLSearchParams({ limit: String(input.limit) });
  if (input.host !== undefined) query.set('host', input.host);
  if (input.fetched !== undefined) query.set('fetched', String(input.fetched));
  if (input.q) query.set('q', input.q);
  if (input.cursor) query.set('cursor', input.cursor);
  return api(
    `${scanPath(workspaceId, scanId)}/resource-map?${query.toString()}`,
    agentReadinessResourceMapSchema,
    { signal },
  );
};

export const getReadinessEvidence = (
  api: Api,
  workspaceId: string,
  scanId: string,
  evidenceId: string,
  signal: AbortSignal,
) =>
  api(
    `${scanPath(workspaceId, scanId)}/evidence/${encodeURIComponent(evidenceId)}`,
    agentReadinessEvidenceSchema,
    { signal },
  );

export const compareReadinessScans = (
  api: Api,
  workspaceId: string,
  from: string,
  to: string,
  signal: AbortSignal,
) =>
  api(
    `${basePath(workspaceId)}/comparison?${new URLSearchParams({ from, to }).toString()}`,
    agentReadinessComparisonSchema,
    { signal },
  );

export const createReadinessFixPrompt = (
  api: Api,
  workspaceId: string,
  scanId: string,
  findingIds: readonly string[],
) =>
  api(
    `${scanPath(workspaceId, scanId)}/fix-prompt`,
    agentReadinessFixPromptSchema,
    { method: 'POST', body: { findingIds } },
  );

export const downloadReadinessSkill = (
  api: Api,
  workspaceId: string,
  scanId: string,
  findingIds: readonly string[],
) =>
  api(`${scanPath(workspaceId, scanId)}/skill`, z.instanceof(Blob), {
    method: 'POST',
    body: { findingIds },
    accept: 'blob',
  });
