import {
  sdkSetupAvailabilitySchema,
  sdkSetupGithubSchema,
  sdkSetupLocalPlanSchema,
  sdkSetupPlanReadSchema,
  sdkSetupPlanViewSchema,
  sdkSetupRepositoryChoicesSchema,
  type SdkSetupServiceChangeRequest,
  type SdkSetupStartRequest,
} from '@agentrail/contracts';
import type { Api } from '../client';

function setupPath(workspaceId: string) {
  return `/v1/workspaces/${encodeURIComponent(workspaceId)}/sdk-setup`;
}

function planPath(workspaceId: string, planId: string) {
  return `${setupPath(workspaceId)}/plans/${encodeURIComponent(planId)}`;
}

// Whether setup is on for the workspace's organization. Any member may ask;
// it is how the page and the Ask Coon button decide whether setup appears.
export const getAvailability = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(`${setupPath(workspaceId)}/availability`, sdkSetupAvailabilitySchema, {
    signal,
  });

// What GitHub lets Agentrail do in the installation, read from GitHub now.
export const getGithubAccess = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) => api(`${setupPath(workspaceId)}/github`, sdkSetupGithubSchema, { signal });

// Every repository the installation can see, archived and forks left out.
export const listRepositories = (
  api: Api,
  workspaceId: string,
  signal: AbortSignal,
) =>
  api(
    `${setupPath(workspaceId)}/repositories`,
    sdkSetupRepositoryChoicesSchema,
    { signal },
  );

export const getPlan = (api: Api, workspaceId: string, signal: AbortSignal) =>
  api(`${setupPath(workspaceId)}/plan`, sdkSetupPlanReadSchema, { signal });

// Ticks a repository, by GitHub's id, and asks for its services to be found.
export const addRepository = (
  api: Api,
  workspaceId: string,
  githubRepositoryId: string,
) =>
  api(`${setupPath(workspaceId)}/plan/repositories`, sdkSetupPlanViewSchema, {
    method: 'POST',
    body: { githubRepositoryId },
  });

export const removeRepository = (
  api: Api,
  workspaceId: string,
  planId: string,
  repositoryId: string,
) =>
  api(
    `${planPath(workspaceId, planId)}/repositories/${encodeURIComponent(repositoryId)}`,
    sdkSetupPlanViewSchema,
    { method: 'DELETE' },
  );

export const scanRepository = (
  api: Api,
  workspaceId: string,
  planId: string,
  repositoryId: string,
) =>
  api(
    `${planPath(workspaceId, planId)}/repositories/${encodeURIComponent(repositoryId)}/scan`,
    sdkSetupPlanViewSchema,
    { method: 'POST' },
  );

export const changeService = (
  api: Api,
  workspaceId: string,
  planId: string,
  serviceId: string,
  change: SdkSetupServiceChangeRequest,
) =>
  api(
    `${planPath(workspaceId, planId)}/services/${encodeURIComponent(serviceId)}`,
    sdkSetupPlanViewSchema,
    { method: 'PATCH', body: change },
  );

export const startAttempts = (
  api: Api,
  workspaceId: string,
  body: SdkSetupStartRequest,
) =>
  api(`${setupPath(workspaceId)}/attempts`, sdkSetupPlanViewSchema, {
    method: 'POST',
    body,
  });

export const getLocalPlan = (
  api: Api,
  workspaceId: string,
  planId: string,
  repositoryId: string,
  signal: AbortSignal,
) =>
  api(
    `${planPath(workspaceId, planId)}/repositories/${encodeURIComponent(repositoryId)}/local-plan`,
    sdkSetupLocalPlanSchema,
    { signal },
  );
