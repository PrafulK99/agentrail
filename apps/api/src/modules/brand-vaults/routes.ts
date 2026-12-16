import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { ApplicationError } from '../../errors/index.js';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import {
  brandVaultCompetitorCreateRequestSchema,
  brandVaultCompetitorCreateResponseSchema,
  brandVaultCompetitorDomainRequestSchema,
  brandVaultCompetitorDomainResponseSchema,
  brandVaultEntityParamsSchema,
  brandVaultFactCreateRequestSchema,
  brandVaultFactDeletionResponseSchema,
  brandVaultFactEditRequestSchema,
  brandVaultFactParamsSchema,
  brandVaultFactSchema,
  brandVaultFactSourcesResponseSchema,
  brandVaultResearchRequestResponseSchema,
  brandVaultResearchResponseSchema,
  brandVaultResponseSchema,
  brandVaultVersionParamsSchema,
  brandVaultVersionResponseSchema,
  brandVaultWorkspaceParamsSchema,
} from './schema.js';
import type { BrandVaultService, ResearchRequestOutcome } from './service.js';

/**
 * A Free organization asked for more research than its monthly allowance.
 * Its own code, so the Brand Vault page can tell it from a failed request.
 */
export class FreeResearchAllowanceExhaustedError extends ApplicationError {
  readonly code = 'FREE_RESEARCH_ALLOWANCE_EXHAUSTED';
  readonly statusCode = 403;

  constructor(
    refusal: Extract<
      ResearchRequestOutcome,
      { kind: 'free_allowance_exhausted' }
    >,
  ) {
    const runs =
      refusal.limit === 1
        ? 'one research run'
        : `${String(refusal.limit)} research runs`;
    super(
      `The Free plan includes ${runs} a month, and your organization has used this month's. Research can run again on ${refusal.resetsAt.slice(0, 10)} (UTC).`,
    );
  }
}

class ResearchUnavailableError extends ApplicationError {
  readonly code = 'BRAND_RESEARCH_UNAVAILABLE';
  readonly statusCode = 409;
  constructor() {
    super(
      'Brand Vault research is unavailable. Ask your administrator to configure ANTHROPIC_API_KEY and restart the API.',
    );
  }
}

interface BrandVaultRoutesOptions {
  brandVaultService: BrandVaultService;
}

const BASE = '/v1/workspaces/:workspaceId/brand-vault';

/** Members read the Brand Vault; Admins add, edit and delete its facts, correct a competitor's website and request research. */
export const brandVaultRoutes: FastifyPluginAsync<BrandVaultRoutesOptions> = (
  app,
  { brandVaultService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    BASE,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getBrandVault',
        summary:
          "Read the workspace's Brand Vault: its entities, their facts and the current version",
        params: brandVaultWorkspaceParamsSchema,
        response: { 200: brandVaultResponseSchema },
      },
    },
    (request) =>
      brandVaultService.get(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.get(
    `${BASE}/facts/:factId/sources`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listBrandVaultFactSources',
        summary: "List a Brand Vault fact's sources",
        params: brandVaultFactParamsSchema,
        response: { 200: brandVaultFactSourcesResponseSchema },
      },
    },
    (request) =>
      brandVaultService.sources(organizationContextOf(request), request.params),
  );

  typedApp.get(
    `${BASE}/versions/:versionId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getBrandVaultVersion',
        summary:
          'Read the immutable product facts used by a Brand Vault version, for agents',
        params: brandVaultVersionParamsSchema,
        response: { 200: brandVaultVersionResponseSchema },
      },
    },
    (request) =>
      brandVaultService.version(organizationContextOf(request), request.params),
  );

  typedApp.get(
    `${BASE}/research`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getBrandVaultResearch',
        summary:
          "Read the Brand Vault's newest research run and what the newest full run could not read",
        params: brandVaultWorkspaceParamsSchema,
        response: { 200: brandVaultResearchResponseSchema },
      },
    },
    (request) =>
      brandVaultService.research(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.post(
    `${BASE}/facts`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createBrandVaultFact',
        summary: 'Add a fact to the Brand Vault',
        params: brandVaultWorkspaceParamsSchema,
        body: brandVaultFactCreateRequestSchema,
        response: { 201: brandVaultFactSchema },
      },
    },
    async (request, reply) => {
      const fact = await brandVaultService.addFact(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply.code(201).send(fact);
    },
  );

  typedApp.patch(
    `${BASE}/facts/:factId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'editBrandVaultFact',
        summary:
          "Replace a Brand Vault fact's value; the new value is a new fact",
        params: brandVaultFactParamsSchema,
        body: brandVaultFactEditRequestSchema,
        response: { 200: brandVaultFactSchema },
      },
    },
    (request) =>
      brandVaultService.editFact(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.delete(
    `${BASE}/facts/:factId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteBrandVaultFact',
        summary: 'Delete a Brand Vault fact; research does not bring it back',
        params: brandVaultFactParamsSchema,
        response: { 200: brandVaultFactDeletionResponseSchema },
      },
    },
    async (request) => {
      await brandVaultService.deleteFact(
        organizationAdminContextOf(request),
        request.params,
      );
      return { deletedFactId: request.params.factId };
    },
  );

  typedApp.post(
    `${BASE}/competitors`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createBrandVaultCompetitor',
        summary: 'Add a competitor to the Brand Vault',
        params: brandVaultWorkspaceParamsSchema,
        body: brandVaultCompetitorCreateRequestSchema,
        response: { 201: brandVaultCompetitorCreateResponseSchema },
      },
    },
    async (request, reply) => {
      const competitor = await brandVaultService.addCompetitor(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply.code(201).send(competitor);
    },
  );

  typedApp.patch(
    `${BASE}/entities/:entityId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'changeBrandVaultCompetitorDomain',
        summary:
          "Change a competitor's website. Its facts move there; the previous website is no longer listed",
        params: brandVaultEntityParamsSchema,
        body: brandVaultCompetitorDomainRequestSchema,
        response: { 200: brandVaultCompetitorDomainResponseSchema },
      },
    },
    (request) =>
      brandVaultService.changeCompetitorDomain(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.post(
    `${BASE}/research`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'requestBrandVaultResearch',
        summary: 'Run Brand Vault research again',
        description:
          'Returns 409 BRAND_RESEARCH_UNAVAILABLE when research is not configured for an existing workspace.',
        params: brandVaultWorkspaceParamsSchema,
        response: { 202: brandVaultResearchRequestResponseSchema },
      },
    },
    async (request, reply) => {
      const outcome = await brandVaultService.requestResearch(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      );
      if (outcome.kind === 'unavailable') throw new ResearchUnavailableError();
      if (outcome.kind === 'free_allowance_exhausted')
        throw new FreeResearchAllowanceExhaustedError(outcome);
      return reply.code(202).send({ requested: true });
    },
  );
  return Promise.resolve();
};
