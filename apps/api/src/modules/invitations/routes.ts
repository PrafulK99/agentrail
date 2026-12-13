import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { invitationLinkSchema } from '@agentrail/contracts';
import { recordNotFound } from '../../errors/index.js';

import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  invitationAcceptanceRequestSchema,
  invitationAcceptanceResponseSchema,
  invitationCommandHeadersSchema,
  invitationCreateRequestSchema,
  invitationParamsSchema,
  invitationResponseSchema,
  organizationInvitationListResponseSchema,
  organizationInvitationParamsSchema,
  organizationParamsSchema,
  paginationQuerySchema,
  pendingInvitationListResponseSchema,
} from './schema.js';
import type { InvitationService } from './service.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import {
  identityContextOf,
  organizationAdminContextOf,
} from '../../plugins/authentication.js';

interface InvitationRoutesOptions {
  invitationService: InvitationService;
  accountObserver?: AccountObserver;
}

export const invitationRoutes: FastifyPluginAsync<InvitationRoutesOptions> = (
  app,
  { invitationService, accountObserver },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/invitations/pending',
    {
      preHandler: [app.requireActiveIdentity, app.requireHumanSession],
      schema: {
        operationId: 'listMyPendingInvitations',
        summary: "List the signed-in user's pending invitations",
        querystring: paginationQuerySchema,
        response: { 200: pendingInvitationListResponseSchema },
      },
    },
    (request) =>
      invitationService.listPending(identityContextOf(request), request.query),
  );

  typedApp.get(
    '/v1/organizations/:orgId/invitations',
    {
      preHandler: app.requireActiveIdentity,
      schema: {
        operationId: 'listInvitations',
        summary: "List an organization's invitations",
        params: organizationParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: organizationInvitationListResponseSchema },
      },
    },
    (request) =>
      invitationService.listOrganization(
        identityContextOf(request),
        request.params.orgId,
        request.query,
      ),
  );

  typedApp.get(
    '/v1/organizations/:orgId/invitations/:invitationId/link',
    {
      preHandler: [app.requireOrganizationAdmin, app.requireHumanSession],
      schema: {
        operationId: 'getInvitationLink',
        summary: 'Get the acceptance link for a pending invitation',
        params: organizationInvitationParamsSchema,
        response: { 200: invitationLinkSchema },
      },
    },
    async (request, reply) => {
      const { orgId } = organizationAdminContextOf(request);
      if (orgId !== request.params.orgId) throw recordNotFound('organization');
      const link = await invitationService.getLink(
        orgId,
        request.params.invitationId,
      );
      if (!link) throw recordNotFound('invitation');
      return reply.header('Cache-Control', 'no-store').send(link);
    },
  );

  typedApp.post(
    '/v1/organizations/:orgId/invitations',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'createInvitation',
        summary: 'Invite someone to an organization',
        headers: invitationCommandHeadersSchema,
        params: organizationParamsSchema,
        body: invitationCreateRequestSchema,
        response: {
          200: authSyncOperationResponseSchema,
          201: invitationResponseSchema,
          202: authSyncOperationPendingResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await invitationService.create(
        identityContextOf(request),
        request.params.orgId,
        request.body,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'created':
          return reply.code(201).send(outcome.invitation);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
        case 'pending':
          return reply.code(202).send(outcome.operation);
      }
    },
  );

  typedApp.post(
    '/v1/invitations/accept',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'acceptInvitation',
        summary: 'Accept an invitation',
        headers: invitationCommandHeadersSchema,
        body: invitationAcceptanceRequestSchema,
        response: {
          200: z.union([
            invitationAcceptanceResponseSchema,
            authSyncOperationResponseSchema,
          ]),
          202: authSyncOperationPendingResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await invitationService.accept(
        identityContextOf(request),
        request.body,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'accepted': {
          const { membership } = outcome.acceptance;
          // The person's email is the invited one, which WorkOS verified
          // before the bootstrap that made their account.
          accountObserver?.observe(request, () => ({
            surface: 'browser',
            checkpoint: 'account_joined',
            authMethod: 'unknown',
            principalId: membership.userId,
            account: { kind: 'user', id: membership.userId },
            email: membership.email,
            emailVerified: true,
            idempotencyKey: `account_joined:${membership.id}`,
          }));
          return reply.code(200).send(outcome.acceptance);
        }
        case 'replayed':
          return reply.code(200).send(outcome.operation);
        case 'pending':
          return reply.code(202).send(outcome.operation);
      }
    },
  );

  typedApp.post(
    '/v1/invitations/:invitationId/decline',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'declineInvitation',
        summary: 'Decline an invitation',
        headers: invitationCommandHeadersSchema,
        params: invitationParamsSchema,
        response: {
          200: z.union([
            invitationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
        },
      },
    },
    async (request, reply) => {
      const outcome = await invitationService.decline(
        identityContextOf(request),
        request.params.invitationId,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'restricted':
          return reply.code(200).send(outcome.invitation);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
      }
    },
  );

  typedApp.post(
    '/v1/organizations/:orgId/invitations/:invitationId/revoke',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'revokeInvitation',
        summary: 'Revoke an invitation',
        headers: invitationCommandHeadersSchema,
        params: organizationInvitationParamsSchema,
        response: {
          200: z.union([
            invitationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
        },
      },
    },
    async (request, reply) => {
      const outcome = await invitationService.revoke(
        identityContextOf(request),
        request.params.orgId,
        request.params.invitationId,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'restricted':
          return reply.code(200).send(outcome.invitation);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
      }
    },
  );

  typedApp.post(
    '/v1/organizations/:orgId/invitations/:invitationId/resend',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'resendInvitation',
        summary: 'Send an invitation again',
        headers: invitationCommandHeadersSchema,
        params: organizationInvitationParamsSchema,
        response: {
          200: authSyncOperationResponseSchema,
          201: invitationResponseSchema,
          202: authSyncOperationPendingResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await invitationService.resend(
        identityContextOf(request),
        request.params.orgId,
        request.params.invitationId,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'created':
          return reply.code(201).send(outcome.invitation);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
        case 'pending':
          return reply.code(202).send(outcome.operation);
      }
    },
  );

  return Promise.resolve();
};
