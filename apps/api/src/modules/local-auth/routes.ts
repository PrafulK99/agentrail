import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { parseCookie, stringifySetCookie } from 'cookie';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';

import { ApplicationError, AuthenticationError } from '../../errors/index.js';
import {
  acceptedResponseSchema,
  csrfHeadersSchema,
  emailRequestSchema,
  logInRequestSchema,
  passwordResetConfirmRequestSchema,
  refreshRequestSchema,
  sessionResponseSchema,
  signUpRequestSchema,
  tokenRequestSchema,
} from './schema.js';
import type { IssuedSession, LocalAuthService } from './service.js';

class SignupInvitationRequiredError extends ApplicationError {
  readonly statusCode = 403;
  readonly code = 'SIGNUP_INVITATION_REQUIRED';

  constructor() {
    super(
      'Public signup is closed. Ask an administrator for an invitation or sign in with an existing account.',
    );
  }
}

interface LocalAuthRoutesOptions {
  service: LocalAuthService;
}

/**
 * The refresh token lives only in an HttpOnly, SameSite=Strict cookie. Over
 * HTTPS it is `__Host-` prefixed and Secure; on a plain-HTTP loopback
 * deployment (a developer's machine) it cannot be Secure, so it carries no
 * prefix. Refresh and sign-out also need the CSRF token the last answer
 * gave, in `X-CSRF-Token`: a page on another site can make the browser send
 * the cookie, but cannot read that token.
 */
const SECURE_COOKIE = '__Host-agentrail_session';
const LOOPBACK_COOKIE = 'agentrail_session';
const ANONYMOUS_REQUESTS_PER_MINUTE = 10;

const SESSION_REQUIRED = 'Sign in to continue.';

export const localAuthRoutes: FastifyPluginAsync<LocalAuthRoutesOptions> = (
  app,
  { service },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const secure = service.cookiePolicy === 'https';
  const cookieName = secure ? SECURE_COOKIE : LOOPBACK_COOKIE;
  const limit = (route: string) =>
    app.rateLimit({
      max: ANONYMOUS_REQUESTS_PER_MINUTE,
      timeWindow: '1 minute',
      keyGenerator: (request) => `local-auth:${route}:${request.ip}`,
    });

  const setSessionCookie = (reply: FastifyReply, session: IssuedSession) =>
    reply.header(
      'set-cookie',
      stringifySetCookie({
        name: cookieName,
        value: session.refreshToken,
        httpOnly: true,
        secure,
        sameSite: 'strict',
        path: '/',
        expires: session.sessionExpiresAt,
      }),
    );
  const clearSessionCookie = (reply: FastifyReply) =>
    reply.header(
      'set-cookie',
      stringifySetCookie({
        name: cookieName,
        value: '',
        httpOnly: true,
        secure,
        sameSite: 'strict',
        path: '/',
        expires: new Date(0),
      }),
    );
  const refreshTokenOf = (request: FastifyRequest): string => {
    const value = parseCookie(request.headers.cookie ?? '')[cookieName];
    if (!value) throw new AuthenticationError(SESSION_REQUIRED);
    return value;
  };
  const sessionBody = (session: IssuedSession) => ({
    accessToken: session.accessToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
    csrfToken: session.csrfToken,
    sessionExpiresAt: session.sessionExpiresAt.toISOString(),
    organizationId: session.organizationId,
  });
  const noStore = (reply: FastifyReply) =>
    reply.header('cache-control', 'no-store');

  typedApp.post(
    '/v1/auth/local/signup',
    {
      onRequest: limit('signup'),
      schema: {
        operationId: 'localSignUp',
        summary: 'Create an account with an email and password',
        body: signUpRequestSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      const result = await service.signUp(request.body);
      if (result.kind === 'invitation_required')
        throw new SignupInvitationRequiredError();
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  typedApp.post(
    '/v1/auth/local/login',
    {
      onRequest: limit('login'),
      schema: {
        operationId: 'localLogIn',
        summary: 'Sign in with an email and password',
        body: logInRequestSchema,
        response: { 200: sessionResponseSchema },
      },
    },
    async (request, reply) => {
      const { email, password, organizationId } = request.body;
      const session = await service.logIn({
        email,
        password,
        ...(organizationId !== undefined ? { organizationId } : {}),
        userAgent: request.headers['user-agent'] ?? null,
      });
      setSessionCookie(noStore(reply), session);
      return sessionBody(session);
    },
  );

  typedApp.post(
    '/v1/auth/local/refresh',
    {
      onRequest: limit('refresh'),
      schema: {
        operationId: 'localRefreshSession',
        summary: 'Exchange the session cookie for a new access token',
        headers: csrfHeadersSchema,
        // A refresh that keeps its organization sends no body at all.
        body: refreshRequestSchema.nullish(),
        response: { 200: sessionResponseSchema },
      },
    },
    async (request, reply) => {
      const session = await service.refresh({
        refreshToken: refreshTokenOf(request),
        csrfToken: request.headers['x-csrf-token'],
        ...(request.body?.organizationId !== undefined
          ? { organizationId: request.body.organizationId }
          : {}),
      });
      setSessionCookie(noStore(reply), session);
      return sessionBody(session);
    },
  );

  typedApp.post(
    '/v1/auth/local/logout',
    {
      onRequest: limit('logout'),
      schema: {
        operationId: 'localLogOut',
        summary: 'End this session',
        headers: csrfHeadersSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      await service.logOut({
        refreshToken: refreshTokenOf(request),
        csrfToken: request.headers['x-csrf-token'],
      });
      clearSessionCookie(reply);
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  typedApp.post(
    '/v1/auth/local/verify-email',
    {
      onRequest: limit('verify-email'),
      schema: {
        operationId: 'localVerifyEmail',
        summary: 'Verify an email address with the link it was sent',
        body: tokenRequestSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      await service.verifyEmail(request.body);
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  typedApp.post(
    '/v1/auth/local/verify-email/resend',
    {
      onRequest: limit('verify-email-resend'),
      schema: {
        operationId: 'localResendVerification',
        summary: 'Send the email verification link again',
        body: emailRequestSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      await service.resendVerification(request.body);
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  typedApp.post(
    '/v1/auth/local/password-reset',
    {
      onRequest: limit('password-reset'),
      schema: {
        operationId: 'localRequestPasswordReset',
        summary: 'Email a link to choose a new password',
        body: emailRequestSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      await service.requestPasswordReset(request.body);
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  typedApp.post(
    '/v1/auth/local/password-reset/confirm',
    {
      onRequest: limit('password-reset-confirm'),
      schema: {
        operationId: 'localConfirmPasswordReset',
        summary: 'Choose a new password with the link it was sent',
        body: passwordResetConfirmRequestSchema,
        response: { 202: acceptedResponseSchema },
      },
    },
    async (request, reply) => {
      await service.confirmPasswordReset(request.body);
      clearSessionCookie(reply);
      return reply.code(202).send({ status: 'accepted' as const });
    },
  );

  return Promise.resolve();
};
