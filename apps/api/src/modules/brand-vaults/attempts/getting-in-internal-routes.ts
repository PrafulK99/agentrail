import {
  browserStatePutRequestSchema,
  readMailRequestSchema,
  readMailResponseSchema,
  saveCredentialRequestSchema,
  saveCredentialResponseSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  ApplicationError,
  AuthorizationError,
  ConflictError,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
  ValidationError,
} from '../../../errors/index.js';
import { AgentMailError } from '../../../ports/simulation-inbox.js';
import { attemptScopeOf, attemptTokenCheck } from './attempt-token-check.js';
import type { GettingInService } from './getting-in-service.js';
import { attemptParamsSchema, attemptStoredResponseSchema } from './schema.js';

export interface GettingInInternalRoutesOptions {
  readonly gettingIn: GettingInService;
  /** Signs and checks attempt tokens: the attempt service's own secret. */
  readonly tokenSecret: string;
}

/** A person's credential holds the surface: theirs wins. */
export class SurfaceHeldByCustomerError extends ApplicationError {
  readonly code = 'SURFACE_HELD_BY_CUSTOMER';
  readonly statusCode = 409;
  constructor() {
    super(
      'The customer’s own credential holds this surface, so nothing was saved. List what you made under leftBehind.',
    );
  }
}

/**
 * The workspace's inbox cannot be made: the AgentMail account has no room
 * for it. Asking again cannot change that, so it is not a 5xx the recorder
 * retries; the attempt still ends as ours.
 */
export class InboxUnavailableError extends ApplicationError {
  readonly code = 'INBOX_UNAVAILABLE';
  readonly statusCode = 409;
  constructor(options: { readonly cause: unknown }) {
    super(
      'The workspace’s inbox cannot be made: the mail account has no room for it. Stop and report what you saw.',
      options,
    );
  }
}

/** The login the attempt signed in with was replaced while it ran. */
export class LoginChangedError extends ApplicationError {
  readonly code = 'LOGIN_CHANGED';
  readonly statusCode = 409;
  constructor() {
    super(
      'The login this attempt signed in with was replaced, so its state was not kept.',
    );
  }
}

/**
 * The API halves of an attempt's "read my mail" and "save credential", and
 * the recorder's signed-in state save. The attempt token is
 * checked on `onRequest`, before any body is read, by the same check as the
 * attempt's other routes; the organization and workspace come from the
 * token, never from a body.
 */
export const gettingInInternalRoutes: FastifyPluginAsync<
  GettingInInternalRoutesOptions
> = (app, { gettingIn, tokenSecret }) => {
  app.addHook('onRequest', attemptTokenCheck(tokenSecret));
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/internal/brand-attempts/:attemptId/mail',
    {
      schema: {
        params: attemptParamsSchema,
        body: readMailRequestSchema,
        response: { 200: readMailResponseSchema },
      },
    },
    async (request) => {
      const outcome = await gettingIn
        .readMail(attemptScopeOf(request), request.params.attemptId, {
          after:
            request.body.after === undefined
              ? undefined
              : new Date(request.body.after),
          seen: request.body.seen,
        })
        .catch((error: unknown) => {
          // AgentMail's account has no room for the inbox: final, so a
          // refusal the recorder does not ask again on (still ours).
          if (
            error instanceof AgentMailError &&
            error.status === 403 &&
            error.code === 'limit_exceeded'
          ) {
            // Only a person can free an inbox or change the plan, and the
            // 409 answer is not logged as an error: reported here, every time.
            app.reportFailure(error);
            throw new InboxUnavailableError({ cause: error });
          }
          // Any other refusal but a rate limit -- a revoked key (401), an
          // inbox gone (404) -- is final: asking again cannot change it.
          if (
            error instanceof AgentMailError &&
            error.status !== null &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 429
          )
            throw new TerminalThirdPartyError(
              'The workspace’s mail cannot be read: the mail account refused the read. Stop and report what you saw.',
              { cause: error },
            );
          // AgentMail down or limiting us is ours, never "the mail did not
          // arrive": the recorder asks again within its wait (decisions B).
          if (error instanceof AgentMailError)
            throw new RetryableThirdPartyError(
              'The workspace’s mail could not be read just now. Ask again.',
              { cause: error },
            );
          throw error;
        });
      if (outcome.kind === 'refused')
        throw new AuthorizationError(
          'Only a running getting in whose task reads mail may read the workspace’s mail.',
        );
      return { messages: outcome.messages };
    },
  );

  typed.post(
    '/internal/brand-attempts/:attemptId/credentials',
    {
      schema: {
        params: attemptParamsSchema,
        body: saveCredentialRequestSchema,
        response: { 200: saveCredentialResponseSchema },
      },
    },
    async (request) => {
      const outcome = await gettingIn.saveCredential(
        attemptScopeOf(request),
        request.params.attemptId,
        request.body,
      );
      if (outcome.kind === 'ended')
        throw new ConflictError(
          'This attempt has ended, so it saves no more credentials.',
        );
      if (outcome.kind === 'held_by_customer')
        throw new SurfaceHeldByCustomerError();
      if (outcome.kind === 'bad_url')
        throw new ValidationError(
          'The surface.url must be a full address with its scheme, such as https://mailer.example.com/emails. Save again with that.',
        );
      if (outcome.kind === 'kind_refused')
        throw new ValidationError(
          outcome.allowed.length === 0
            ? `A ${request.body.surface.kind} surface takes no credential.`
            : `A ${request.body.surface.kind} surface takes ${outcome.allowed.join(' or ')}, not ${request.body.kind}.`,
        );
      return { saved: true as const, surfaceEntityId: outcome.surfaceEntityId };
    },
  );

  typed.put(
    '/internal/brand-attempts/:attemptId/browser-state',
    {
      schema: {
        params: attemptParamsSchema,
        body: browserStatePutRequestSchema,
        response: { 200: attemptStoredResponseSchema },
      },
    },
    async (request) => {
      const outcome = await gettingIn.saveBrowserState(
        attemptScopeOf(request),
        request.params.attemptId,
        request.body,
      );
      if (outcome === 'refused')
        throw new AuthorizationError(
          'Only a getting in saves the signed-in browser state.',
        );
      if (outcome === 'login_changed') throw new LoginChangedError();
      return { stored: true as const };
    },
  );
  return Promise.resolve();
};
