import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import {
  organizationPeopleQuerySchema,
  organizationPeopleResponseSchema,
} from '@agentrail/contracts';

import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  leaveOrganizationResponseSchema,
  membershipCommandHeadersSchema,
  membershipParamsSchema,
  membershipRoleUpdateRequestSchema,
  organizationMemberListResponseSchema,
  organizationMembershipMutationResponseSchema,
  organizationParamsSchema,
  paginationQuerySchema,
} from './schema.js';
import { z } from 'zod';
import type { MembershipService } from './service.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import { identityContextOf } from '../../plugins/authentication.js';

interface MembershipRoutesOptions {
  membershipService: MembershipService;
}

export const membershipRoutes: FastifyPluginAsync<MembershipRoutesOptions> = (
  app,
  { membershipService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/organizations/:orgId/memberships',
    {
      preHandler: app.requireActiveIdentity,
      schema: {
        operationId: 'listMemberships',
        summary: "List an organization's members",
        params: organizationParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: organizationMemberListResponseSchema },
      },
    },
    (request) =>
      membershipService.list(
        identityContextOf(request),
        request.params.orgId,
        request.query,
      ),
  );

  typedApp.get(
    '/v1/organizations/:orgId/people',
    {
      preHandler: app.requireActiveIdentity,
      schema: {
        operationId: 'listOrganizationPeople',
        summary: 'List organization members and visible invitations',
        params: organizationParamsSchema,
        querystring: organizationPeopleQuerySchema,
        response: { 200: organizationPeopleResponseSchema },
      },
    },
    (request) =>
      membershipService.listPeople(
        identityContextOf(request),
        request.params.orgId,
        request.query,
      ),
  );

  typedApp.patch(
    '/v1/organizations/:orgId/memberships/:membershipId',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'updateMembership',
        summary: "Change a member's role",
        headers: membershipCommandHeadersSchema,
        params: membershipParamsSchema,
        body: membershipRoleUpdateRequestSchema,
        response: {
          200: z.union([
            organizationMembershipMutationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
          202: authSyncOperationPendingResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await membershipService.updateRole(
        identityContextOf(request),
        request.params.orgId,
        request.params.membershipId,
        request.body,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'updated':
          return reply.code(200).send(outcome.membership);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
        case 'pending':
          return reply.code(202).send(outcome.operation);
      }
    },
  );

  typedApp.delete(
    '/v1/organizations/:orgId/memberships/:membershipId',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'removeMembership',
        summary: 'Remove a member from an organization',
        headers: membershipCommandHeadersSchema,
        params: membershipParamsSchema,
        response: {
          200: z.union([
            organizationMembershipMutationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
        },
      },
    },
    async (request, reply) => {
      const outcome = await membershipService.remove(
        identityContextOf(request),
        request.params.orgId,
        request.params.membershipId,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'removed':
          return reply.code(200).send(outcome.membership);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
      }
    },
  );

  typedApp.post(
    '/v1/organizations/:orgId/leave',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'leaveOrganization',
        summary: 'Leave an organization',
        headers: membershipCommandHeadersSchema,
        params: organizationParamsSchema,
        response: {
          200: z.union([
            leaveOrganizationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
        },
      },
    },
    async (request, reply) => {
      const outcome = await membershipService.leave(
        identityContextOf(request),
        request.params.orgId,
        request.headers['idempotency-key'],
      );
      switch (outcome.kind) {
        case 'left':
          return reply.code(200).send(outcome.result);
        case 'replayed':
          return reply.code(200).send(outcome.operation);
      }
    },
  );

  return Promise.resolve();
};
