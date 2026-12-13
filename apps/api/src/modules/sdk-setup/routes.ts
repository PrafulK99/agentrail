import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import type { SdkSetupLocalRuns } from './local-run-service.js';
import {
  planRepositoryAttemptParamsSchema,
  planRepositoryParamsSchema,
  planServiceParamsSchema,
  sdkSetupAddRepositoryRequestSchema,
  sdkSetupAvailabilitySchema,
  sdkSetupGithubSchema,
  sdkSetupLocalPlanSchema,
  sdkSetupLocalReportRequestSchema,
  sdkSetupLocalReportResponseSchema,
  sdkSetupPlanReadSchema,
  sdkSetupPlanViewSchema,
  sdkSetupRepositoryChoicesSchema,
  sdkSetupServiceChangeRequestSchema,
  sdkSetupStartRequestSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { SdkSetupService } from './service.js';

interface SdkSetupRoutesOptions {
  readonly service: SdkSetupService;
  readonly localRuns: SdkSetupLocalRuns;
}

/**
 * The setup page's routes. Choosing repositories and reviewing what each gets is done by an
 * Admin in their own signed-in session (product doc §6); any member may ask
 * whether setup is available, which is how the web decides to show it. The
 * Local Runner's two routes (§4.5) are an Admin's from any client, since the
 * `sdk` tools wrap them for `agentrail setup apply`.
 */
export const sdkSetupRoutes: FastifyPluginAsync<SdkSetupRoutesOptions> = (
  app,
  { service, localRuns },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/sdk-setup';
  const adminPeople = [app.requireOrganizationAdmin, app.requireHumanSession];

  typed.get(
    `${base}/availability`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSdkSetupAvailability',
        summary: 'Read whether SDK setup is available to the workspace',
        params: workspaceParamsSchema,
        response: { 200: sdkSetupAvailabilitySchema },
      },
    },
    (request) =>
      service.availability(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.get(
    `${base}/github`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'getSdkSetupGithubAccess',
        summary:
          "Read what the workspace's GitHub installation lets SDK setup do",
        params: workspaceParamsSchema,
        response: { 200: sdkSetupGithubSchema },
      },
    },
    (request) =>
      service.github(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.get(
    `${base}/repositories`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'listSdkSetupRepositories',
        summary: 'List the repositories SDK setup can choose from',
        params: workspaceParamsSchema,
        response: { 200: sdkSetupRepositoryChoicesSchema },
      },
    },
    (request) =>
      service.repositories(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.get(
    `${base}/plan`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'getSdkSetupPlan',
        summary:
          "Read the workspace's SDK setup plan, with its services, contracts and merge order",
        params: workspaceParamsSchema,
        response: { 200: sdkSetupPlanReadSchema },
      },
    },
    (request) =>
      service.readPlan(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.post(
    `${base}/plan/repositories`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'addSdkSetupRepository',
        summary: 'Add a repository to the SDK setup plan and find its services',
        params: workspaceParamsSchema,
        body: sdkSetupAddRepositoryRequestSchema,
        response: { 200: sdkSetupPlanViewSchema },
      },
    },
    (request) =>
      service.addRepository(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body.githubRepositoryId,
      ),
  );

  typed.delete(
    `${base}/plans/:planId/repositories/:repositoryId`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'removeSdkSetupRepository',
        summary: 'Take a repository out of the SDK setup plan',
        params: planRepositoryParamsSchema,
        response: { 200: sdkSetupPlanViewSchema },
      },
    },
    (request) =>
      service.removeRepository(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  typed.post(
    `${base}/plans/:planId/repositories/:repositoryId/scan`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'scanSdkSetupRepository',
        summary: "Find a repository's services again",
        params: planRepositoryParamsSchema,
        response: { 202: sdkSetupPlanViewSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          await service.scanRepository(
            organizationAdminContextOf(request),
            request.params,
          ),
        ),
  );

  typed.patch(
    `${base}/plans/:planId/services/:serviceId`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'updateSdkSetupService',
        summary:
          "Change a service's tick, name, hosts or journey source in the SDK setup plan",
        params: planServiceParamsSchema,
        body: sdkSetupServiceChangeRequestSchema,
        response: { 200: sdkSetupPlanViewSchema },
      },
    },
    (request) =>
      service.changeService(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typed.post(
    `${base}/attempts`,
    {
      preHandler: adminPeople,
      schema: {
        operationId: 'startSdkSetupAttempts',
        summary:
          "Start SDK setup for repositories of the workspace's plan, in Cloud or with the Local Runner",
        params: workspaceParamsSchema,
        body: sdkSetupStartRequestSchema,
        response: { 202: sdkSetupPlanViewSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          await service.startAttempts(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );

  typed.get(
    `${base}/plans/:planId/repositories/:repositoryId/local-plan`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'getSdkSetupLocalPlan',
        summary:
          "Read a repository's queued local SDK setup run, frozen plan and instructions, for agentrail setup apply",
        params: planRepositoryParamsSchema,
        response: { 200: sdkSetupLocalPlanSchema },
      },
    },
    (request) => {
      const { workspaceId, planId, repositoryId } = request.params;
      return localRuns.localPlan(organizationAdminContextOf(request), {
        workspaceId,
        planId,
        repository: { id: repositoryId },
      });
    },
  );

  typed.post(
    `${base}/plans/:planId/repositories/:repositoryId/attempts/:attemptId/local-report`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'reportSdkSetupLocalRun',
        summary:
          'Report how a local SDK setup run went, with the pull request it opened',
        params: planRepositoryAttemptParamsSchema,
        body: sdkSetupLocalReportRequestSchema,
        response: { 200: sdkSetupLocalReportResponseSchema },
      },
    },
    (request) =>
      localRuns.reportLocalRun(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  return Promise.resolve();
};
