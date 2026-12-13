import {
  journeyInspectionReadSchema,
  journeyReadHeadersSchema,
  JOURNEY_DIAGNOSTICS_HEADER,
  JOURNEY_CRAWLER_HEADER,
  JOURNEY_IDENTITY_HEADER,
  JOURNEY_LOCATION_HEADER,
  JOURNEY_MCP_HEADER,
  JOURNEY_NESTED_CALL_HEADER,
  JOURNEY_CLI_HEADER,
  JOURNEY_SCRIPTED_INPUT_HEADER,
  JOURNEY_WIRE_HEADER,
  JOURNEY_WIRE_READING_HEADER,
  journeyFilterQuerySchema,
  journeySummaryResponseSchema,
  journeyListQuerySchema,
  journeyListResponseSchema,
  journeyParamsSchema,
  journeyStepPageSchema,
  paginationQuerySchema,
  workspaceParamsSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import {
  listForReader,
  summaryForReader,
  inspectionForReader,
  stepsForReader,
} from './journeys-reader.js';
import type { JourneysService } from './journeys-service.js';

export interface JourneysRoutesOptions {
  readonly journeys: JourneysService;
}

/** A workspace's journeys: any member reads them. */
export const journeysRoutes: FastifyPluginAsync<JourneysRoutesOptions> = (
  app,
  { journeys },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const list = '/v1/workspaces/:workspaceId/journeys';

  typed.get(
    list,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        headers: journeyReadHeadersSchema,
        operationId: 'listJourneys',
        summary:
          "List a workspace's agent journeys, the latest first, with who walked each",
        params: workspaceParamsSchema,
        querystring: journeyListQuerySchema,
        response: { 200: journeyListResponseSchema },
      },
    },
    async (request) =>
      listForReader(
        await journeys.list(
          organizationContextOf(request),
          request.params.workspaceId,
          request.query,
        ),
        {
          diagnostics: request.headers[JOURNEY_DIAGNOSTICS_HEADER] === 'true',
          identity: request.headers[JOURNEY_IDENTITY_HEADER] === 'true',
          location: request.headers[JOURNEY_LOCATION_HEADER] === 'true',
        },
      ),
  );

  typed.get(
    `${list}/summary`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        headers: journeyReadHeadersSchema,
        operationId: 'getJourneySummary',
        summary:
          'Exact live journey counts, observed surfaces and latest matching journeys',
        params: workspaceParamsSchema,
        querystring: journeyFilterQuerySchema,
        response: { 200: journeySummaryResponseSchema },
      },
    },
    async (request) =>
      summaryForReader(
        await journeys.summary(
          organizationContextOf(request),
          request.params.workspaceId,
          request.query,
        ),
        {
          diagnostics: request.headers[JOURNEY_DIAGNOSTICS_HEADER] === 'true',
          identity: request.headers[JOURNEY_IDENTITY_HEADER] === 'true',
        },
      ),
  );

  typed.get(
    `${list}/:journeyId/inspection`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        headers: journeyReadHeadersSchema,
        operationId: 'getJourneyInspection',
        summary:
          'Inspect a journey as a whole: who walked it and its span, or say which journey a replaced id became',
        params: journeyParamsSchema,
        response: { 200: journeyInspectionReadSchema },
      },
    },
    async (request) =>
      inspectionForReader(
        await journeys.inspect(organizationContextOf(request), request.params),
        {
          diagnostics: request.headers[JOURNEY_DIAGNOSTICS_HEADER] === 'true',
          identity: request.headers[JOURNEY_IDENTITY_HEADER] === 'true',
          wire: request.headers[JOURNEY_WIRE_HEADER] === 'true',
          wireReading: request.headers[JOURNEY_WIRE_READING_HEADER] === 'true',
          crawler: request.headers[JOURNEY_CRAWLER_HEADER] === 'true',
        },
      ),
  );

  typed.get(
    `${list}/:journeyId/inspection/steps`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        headers: journeyReadHeadersSchema,
        operationId: 'listJourneySteps',
        summary:
          "A page of a journey's steps in order, with their links, ordering and evidence",
        params: journeyParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: journeyStepPageSchema },
      },
    },
    async (request) =>
      stepsForReader(
        await journeys.steps(
          organizationContextOf(request),
          request.params,
          request.query,
        ),
        {
          diagnostics: request.headers[JOURNEY_DIAGNOSTICS_HEADER] === 'true',
          mcp: request.headers[JOURNEY_MCP_HEADER] === 'true',
          cli: request.headers[JOURNEY_CLI_HEADER] === 'true',
          scriptedInput:
            request.headers[JOURNEY_SCRIPTED_INPUT_HEADER] === 'true',
          nestedCall: request.headers[JOURNEY_NESTED_CALL_HEADER] === 'true',
        },
      ),
  );

  return Promise.resolve();
};
