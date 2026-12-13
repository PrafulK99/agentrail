import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import { QuestionLimitError } from './limits.js';
import {
  answerRatingRequestSchema,
  answerRatingResponseSchema,
  cardDecisionRequestSchema,
  cardDecisionResponseSchema,
  conversationAnswerParamsSchema,
  conversationCardParamsSchema,
  conversationDeletionResponseSchema,
  conversationEventsQuerySchema,
  conversationEventsResponseSchema,
  conversationListResponseSchema,
  conversationParamsSchema,
  conversationQuestionRequestSchema,
  conversationQuestionResponseSchema,
  conversationStopResponseSchema,
  paginationQuerySchema,
  realtimeTokenResponseSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { AskAgentrailService } from './service.js';

interface AskAgentrailRoutesOptions {
  readonly service: AskAgentrailService;
}

const BASE = '/v1/workspaces/:workspaceId/ask-agentrail/conversations';

/**
 * Every signed-in Admin and Member, each on their own
 * conversations only: someone else's is answered as not found.
 */
export const askAgentrailRoutes: FastifyPluginAsync<
  AskAgentrailRoutesOptions
> = (app, { service }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    BASE,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listConversations',
        summary: "List the caller's Ask Agentrail conversations",
        params: workspaceParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: conversationListResponseSchema },
      },
    },
    (request) =>
      service.list(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typedApp.post(
    BASE,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'startConversation',
        summary: 'Start an Ask Agentrail conversation with its first question',
        params: workspaceParamsSchema,
        body: conversationQuestionRequestSchema,
        response: { 201: conversationQuestionResponseSchema },
      },
    },
    async (request, reply) => {
      const asked = await service.ask(
        organizationContextOf(request),
        request.params.workspaceId,
        null,
        request.body,
      );
      if (asked.kind === 'limited') throw new QuestionLimitError(asked.message);
      return reply.code(201).send(asked.value);
    },
  );

  typedApp.post(
    `${BASE}/:conversationId/questions`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'askInConversation',
        summary: 'Ask a question in an Ask Agentrail conversation',
        params: conversationParamsSchema,
        body: conversationQuestionRequestSchema,
        response: { 201: conversationQuestionResponseSchema },
      },
    },
    async (request, reply) => {
      const asked = await service.ask(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
        request.body,
      );
      if (asked.kind === 'limited') throw new QuestionLimitError(asked.message);
      return reply.code(201).send(asked.value);
    },
  );

  typedApp.get(
    `${BASE}/:conversationId/events`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listConversationEvents',
        summary: "Read an Ask Agentrail conversation's events",
        params: conversationParamsSchema,
        querystring: conversationEventsQuerySchema,
        response: { 200: conversationEventsResponseSchema },
      },
    },
    (request) =>
      service.read(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
        request.query.after,
      ),
  );

  typedApp.post(
    `${BASE}/:conversationId/cards/:cardId/decision`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'decideConversationCard',
        summary: 'Approve or reject a change Ask Agentrail proposed',
        params: conversationCardParamsSchema,
        body: cardDecisionRequestSchema,
        response: { 201: cardDecisionResponseSchema },
      },
    },
    async (request, reply) => {
      const decided = await service.decide(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
        request.params.cardId,
        request.body,
      );
      return reply.code(201).send(decided);
    },
  );

  typedApp.post(
    `${BASE}/:conversationId/stop`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'stopConversationAnswer',
        summary: 'Stop the answer Ask Agentrail is writing',
        params: conversationParamsSchema,
        response: { 201: conversationStopResponseSchema },
      },
    },
    async (request, reply) => {
      const stopped = await service.stop(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
      );
      return reply.code(201).send(stopped);
    },
  );

  typedApp.post(
    `${BASE}/:conversationId/answers/:answerId/rating`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'rateConversationAnswer',
        summary: 'Rate an Ask Agentrail answer',
        params: conversationAnswerParamsSchema,
        body: answerRatingRequestSchema,
        response: { 201: answerRatingResponseSchema },
      },
    },
    async (request, reply) => {
      const rated = await service.rate(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
        request.params.answerId,
        request.body,
      );
      return reply.code(201).send(rated);
    },
  );

  typedApp.delete(
    `${BASE}/:conversationId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'deleteConversation',
        summary: 'Delete an Ask Agentrail conversation from the list',
        params: conversationParamsSchema,
        response: { 200: conversationDeletionResponseSchema },
      },
    },
    (request) =>
      service.delete(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
      ),
  );

  typedApp.post(
    `${BASE}/:conversationId/realtime-token`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'createConversationRealtimeToken',
        summary: "Subscribe to an Ask Agentrail conversation's live answer",
        params: conversationParamsSchema,
        response: { 200: realtimeTokenResponseSchema },
      },
    },
    (request) =>
      service.token(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.conversationId,
      ),
  );

  return Promise.resolve();
};
