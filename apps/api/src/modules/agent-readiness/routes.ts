import { Readable } from 'node:stream';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { ConflictError, NotFoundError } from '../../errors/index.js';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import type { ReadOutcome, ReadinessReadService } from './read-service.js';
import type { ReadinessScanService } from './scan-service.js';
import {
  agentReadinessComparisonQuerySchema,
  agentReadinessComparisonSchema,
  agentReadinessEvidenceParamsSchema,
  agentReadinessEvidenceSchema,
  agentReadinessFixPromptSchema,
  agentReadinessFixRequestSchema,
  agentReadinessResourceMapSchema,
  agentReadinessResourceMapQuerySchema,
  agentReadinessScanDetailSchema,
  agentReadinessScanPageSchema,
  agentReadinessScanParamsSchema,
  agentReadinessScanSchema,
  agentReadinessSettingsRequestSchema,
  agentReadinessSettingsSchema,
  agentReadinessWorkspaceParamsSchema,
  pageNumberQuerySchema,
} from './schema.js';
import type { ReadinessSettingsService } from './settings-service.js';

export interface ReadinessRoutesOptions {
  readonly settings: ReadinessSettingsService;
  readonly scans: ReadinessScanService;
  readonly read: ReadinessReadService;
}

const BASE = '/v1/workspaces/:workspaceId/agent-readiness';

/** A read outcome as HTTP: the value, or the error that names what is missing. */
function valueOf<T>(outcome: ReadOutcome<T>): T {
  if (outcome.kind === 'not_found')
    throw new NotFoundError(
      'A readiness scan you asked for, or the part of it you asked for, does not exist or you do not have access to it.',
    );
  if (outcome.kind === 'not_scored')
    throw new ConflictError(
      'A readiness scan you asked for has no result. Only a scan that finished has one; a scan still running has it once it ends.',
    );
  return outcome.value;
}

export const readinessRoutes: FastifyPluginAsync<ReadinessRoutesOptions> = (
  app,
  { settings, scans, read },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    `${BASE}/settings`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getAgentReadinessSettings',
        summary: "Read the workspace's readiness settings",
        params: agentReadinessWorkspaceParamsSchema,
        response: { 200: agentReadinessSettingsSchema },
      },
    },
    (request) =>
      settings.read(organizationContextOf(request), request.params.workspaceId),
  );

  typed.put(
    `${BASE}/settings`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateAgentReadinessSettings',
        summary: 'Save readiness settings; with readiness on, a scan starts',
        params: agentReadinessWorkspaceParamsSchema,
        body: agentReadinessSettingsRequestSchema,
        response: { 200: agentReadinessSettingsSchema },
      },
    },
    (request) =>
      settings.save(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      ),
  );

  typed.post(
    `${BASE}/scans`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'startAgentReadinessScan',
        summary: 'Scan now, or return the scan already active',
        params: agentReadinessWorkspaceParamsSchema,
        response: {
          200: agentReadinessScanSchema,
          201: agentReadinessScanSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await scans.scanNow(
        organizationContextOf(request),
        request.params.workspaceId,
      );
      if (outcome.kind === 'off')
        throw new ConflictError(
          'Readiness is off for this workspace. Turn it on in readiness settings to run a scan.',
        );
      return reply
        .code(outcome.kind === 'started' ? 201 : 200)
        .send(outcome.scan);
    },
  );

  typed.get(
    `${BASE}/scans`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listAgentReadinessScans',
        summary: "List the workspace's readiness scans, newest first",
        params: agentReadinessWorkspaceParamsSchema,
        querystring: pageNumberQuerySchema,
        response: { 200: agentReadinessScanPageSchema },
      },
    },
    (request) =>
      read.page(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${BASE}/scans/:scanId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getAgentReadinessScan',
        summary: 'Read a readiness scan and, once scored, its findings',
        params: agentReadinessScanParamsSchema,
        response: { 200: agentReadinessScanDetailSchema },
      },
    },
    async (request) =>
      valueOf(
        await read.detail(organizationContextOf(request), request.params),
      ),
  );

  typed.get(
    `${BASE}/scans/:scanId/resource-map`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getAgentReadinessResourceMap',
        summary:
          "A scan's pages and how they link to each other and to metadata",
        params: agentReadinessScanParamsSchema,
        querystring: agentReadinessResourceMapQuerySchema,
        response: { 200: agentReadinessResourceMapSchema },
      },
    },
    async (request) =>
      valueOf(
        await read.resourceMap(
          organizationContextOf(request),
          request.params,
          request.query,
        ),
      ),
  );

  typed.get(
    `${BASE}/scans/:scanId/evidence/:evidenceId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getAgentReadinessEvidence',
        summary: 'What a scan requested and what came back',
        params: agentReadinessEvidenceParamsSchema,
        response: { 200: agentReadinessEvidenceSchema },
      },
    },
    async (request) =>
      valueOf(
        await read.evidence(organizationContextOf(request), request.params),
      ),
  );

  typed.get(
    `${BASE}/comparison`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'compareAgentReadinessScans',
        summary: 'Compare two finished scans finding by finding',
        params: agentReadinessWorkspaceParamsSchema,
        querystring: agentReadinessComparisonQuerySchema,
        response: { 200: agentReadinessComparisonSchema },
      },
    },
    async (request) =>
      valueOf(
        await read.comparison(
          organizationContextOf(request),
          request.params.workspaceId,
          request.query,
        ),
      ),
  );

  typed.post(
    `${BASE}/scans/:scanId/fix-prompt`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'createAgentReadinessFixPrompt',
        summary: 'A fix prompt for a coding agent, for the selected findings',
        params: agentReadinessScanParamsSchema,
        body: agentReadinessFixRequestSchema,
        response: { 200: agentReadinessFixPromptSchema },
      },
    },
    async (request) => ({
      prompt: valueOf(
        await read.fixPrompt(
          organizationContextOf(request),
          request.params,
          request.body.findingIds,
        ),
      ),
    }),
  );

  typed.post(
    `${BASE}/scans/:scanId/skill`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'downloadAgentReadinessSkill',
        summary: 'The fix prompt as an agent skill, a ZIP download',
        params: agentReadinessScanParamsSchema,
        body: agentReadinessFixRequestSchema,
      },
      // Streamed, so held to progress rather than the ordinary deadline.
      config: { download: true },
    },
    async (request, reply) => {
      const skill = valueOf(
        await read.skill(
          organizationContextOf(request),
          request.params,
          request.body.findingIds,
        ),
      );
      return reply
        .code(200)
        .type('application/zip')
        .header(
          'content-disposition',
          'attachment; filename="improve-agent-readiness.zip"',
        )
        .send(Readable.from([Buffer.from(skill)]));
    },
  );

  return Promise.resolve();
};
