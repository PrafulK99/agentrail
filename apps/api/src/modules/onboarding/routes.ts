import {
  accessReadResponseSchema,
  type AccessReadResponse,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import type { OrganizationAccessContext } from '../../access/access-context-service.js';
import { NotFoundError } from '../../errors/index.js';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import {
  onboardingAdvanceRequestSchema,
  onboardingParamsSchema,
  onboardingResponseSchema,
} from './schema.js';
import type { OnboardingService } from './service.js';

/** Getting in's access read, which answers the sign-up ask's dismissal. */
export interface AccessReader {
  access(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<AccessReadResponse>;
}

interface OnboardingRoutesOptions {
  onboardingService: OnboardingService;
  /** Present where simulations run; the sign-up ask exists only there. */
  gettingIn?: AccessReader;
}

export const onboardingRoutes: FastifyPluginAsync<OnboardingRoutesOptions> = (
  app,
  { onboardingService, gettingIn },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/workspaces/:workspaceId/onboarding',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getOnboarding',
        summary: "Read the workspace's setup progress",
        params: onboardingParamsSchema,
        response: { 200: onboardingResponseSchema },
      },
    },
    async (request) => {
      const result = await onboardingService.read(
        organizationContextOf(request),
        request.params.workspaceId,
      );
      // A workspace whose flow has not started has no onboarding to read. The
      // absence is the answer, and it saves inventing a step value that means
      // "not yet" for a client that only ever sees it once.
      if (result.kind === 'absent') {
        throw new NotFoundError(
          'Setup has not been started for this workspace.',
        );
      }
      return result.state;
    },
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/onboarding/advance',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'advanceOnboarding',
        summary: "Advance the workspace's setup",
        params: onboardingParamsSchema,
        // Nullish rather than optional: starting the flow carries no step,
        // because there is no row yet to disagree with, and a POST sent with
        // no body at all arrives here as null.
        body: onboardingAdvanceRequestSchema.nullish(),
        response: { 200: onboardingResponseSchema },
      },
    },
    (request) =>
      onboardingService.advance(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body ?? {},
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/onboarding/ready-notice/dismiss',
    {
      // Anyone in the workspace may dismiss it (product doc §10).
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'dismissOnboardingNotice',
        summary: 'Dismiss the ready-to-review notice for the workspace',
        params: onboardingParamsSchema,
        response: { 200: onboardingResponseSchema },
      },
    },
    async (request) => {
      const result = await onboardingService.dismissReadyNotice(
        organizationContextOf(request),
        request.params.workspaceId,
      );
      if (result.kind === 'absent') {
        throw new NotFoundError(
          'Setup has not been started for this workspace.',
        );
      }
      return result.state;
    },
  );
  if (gettingIn)
    typedApp.post(
      '/v1/workspaces/:workspaceId/onboarding/sign-up-ask/dismiss',
      {
        // Admins only: only an Admin can act on the ask.
        preHandler: app.requireOrganizationAdmin,
        schema: {
          operationId: 'dismissSignUpAsk',
          summary:
            'Close the sign-up ask for the workspace until getting in is refused again',
          params: onboardingParamsSchema,
          response: { 200: accessReadResponseSchema },
        },
      },
      async (request) => {
        const context = organizationAdminContextOf(request);
        const result = await onboardingService.dismissSignUpAsk(
          context,
          request.params.workspaceId,
        );
        if (result.kind === 'absent') {
          throw new NotFoundError(
            'Setup has not been started for this workspace.',
          );
        }
        // Read after the commit: the dismissal is now newer than every
        // ended attempt, so showAsk is false.
        return gettingIn.access(context, request.params.workspaceId);
      },
    );
  return Promise.resolve();
};
