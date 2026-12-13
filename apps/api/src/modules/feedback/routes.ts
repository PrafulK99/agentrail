import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FeedbackProjectCard } from '@agentrail/contracts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import { authenticatedRateLimitedRouteConfig } from '../../plugins/rate-limit.js';
import {
  formErrorsOf,
  formValues,
  PAGE_HEADERS,
  renderFeedbackPage,
  renderFeedbackText,
  renderReceipt,
  renderStatusPage,
} from './page.js';
import {
  feedbackFormBodySchema,
  feedbackPageParamsSchema,
  feedbackPageQuerySchema,
  feedbackProjectCardSchema,
  feedbackProjectCreateRequestSchema,
  feedbackProjectDeletionResponseSchema,
  feedbackProjectPageQuerySchema,
  feedbackProjectPageSchema,
  feedbackProjectParamsSchema,
  feedbackProjectSchema,
  feedbackProjectStatusRequestSchema,
  feedbackProjectUpdateRequestSchema,
  feedbackReportJsonSchemaSchema,
  feedbackReportListResponseSchema,
  feedbackReportReceiptSchema,
  feedbackReportSubmissionSchema,
  feedbackSigningSecretCreatedSchema,
  feedbackSigningSecretListResponseSchema,
  feedbackSigningSecretParamsSchema,
  feedbackSignatureHeadersSchema,
  feedbackPlacementCreateRequestSchema,
  feedbackPlacementListResponseSchema,
  feedbackPlacementParamsSchema,
  feedbackPlacementRemovalResponseSchema,
  feedbackPlacementSchema,
  feedbackSigningSecretRevocationResponseSchema,
  feedbackSlugParamsSchema,
  paginationQuerySchema,
  workspaceParamsSchema,
} from './schema.js';
import type { FeedbackProjectService } from './service.js';
import {
  CLOSED_PROJECT_SENTENCE,
  FeedbackProjectLimitReachedError,
  UNKNOWN_PROJECT_SENTENCE,
  type FeedbackSubmissionService,
} from './submission-service.js';

/** A report is small; anything larger is refused before it is read. */
const REPORT_BODY_LIMIT_BYTES = 16_384;
/** One network address, across every project. */
const REPORTS_PER_ADDRESS_PER_MINUTE = 30;

export interface FeedbackRoutesOptions {
  projectService: FeedbackProjectService;
  submissionService: FeedbackSubmissionService;
  /**
   * The feedback hostname as a `Host` header carries it. The public routes
   * answer only there; on any other hostname they do not exist.
   */
  publicHost: string;
}

export const feedbackRoutes: FastifyPluginAsync<FeedbackRoutesOptions> = (
  app,
  { projectService, submissionService, publicHost },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const projects = '/v1/workspaces/:workspaceId/feedback-projects';
  const project = `${projects}/:projectId`;

  typedApp.get(
    projects,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listFeedbackProjects',
        summary: "List the workspace's feedback projects",
        params: workspaceParamsSchema,
        querystring: feedbackProjectPageQuerySchema,
        response: { 200: feedbackProjectPageSchema },
      },
    },
    (request) =>
      projectService.page(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typedApp.post(
    projects,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createFeedbackProject',
        summary: 'Create a feedback project',
        params: workspaceParamsSchema,
        body: feedbackProjectCreateRequestSchema,
        response: { 201: feedbackProjectSchema },
      },
    },
    async (request, reply) => {
      const created = await projectService.create(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply.code(201).send(created);
    },
  );

  typedApp.get(
    project,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getFeedbackProject',
        summary: 'Get a feedback project',
        params: feedbackProjectParamsSchema,
        response: { 200: feedbackProjectSchema },
      },
    },
    (request) =>
      projectService.get(organizationContextOf(request), request.params),
  );

  typedApp.patch(
    project,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateFeedbackProject',
        summary: "Change a feedback project's details or settings",
        params: feedbackProjectParamsSchema,
        body: feedbackProjectUpdateRequestSchema,
        response: { 200: feedbackProjectSchema },
      },
    },
    (request) =>
      projectService.update(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.put(
    `${project}/status`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'setFeedbackProjectStatus',
        summary: 'Pause or resume a feedback project',
        params: feedbackProjectParamsSchema,
        body: feedbackProjectStatusRequestSchema,
        response: { 200: feedbackProjectSchema },
      },
    },
    (request) =>
      projectService.setStatus(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.delete(
    project,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteFeedbackProject',
        summary: 'Delete a feedback project',
        params: feedbackProjectParamsSchema,
        response: { 200: feedbackProjectDeletionResponseSchema },
      },
    },
    (request) =>
      projectService.delete(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  typedApp.get(
    `${project}/reports`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listFeedbackReports',
        summary: "List a feedback project's reports, newest first",
        params: feedbackProjectParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: feedbackReportListResponseSchema },
      },
    },
    (request) =>
      projectService.listReports(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );

  // Placements: any member reads them, Admins name and
  // remove them.
  const placements = `${project}/placements`;

  typedApp.get(
    placements,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listFeedbackPlacements',
        summary:
          "List a feedback project's placements and what each brought: page views and its first report",
        params: feedbackProjectParamsSchema,
        response: { 200: feedbackPlacementListResponseSchema },
      },
    },
    (request) =>
      projectService.listPlacements(
        organizationContextOf(request),
        request.params,
      ),
  );

  typedApp.post(
    placements,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createFeedbackPlacement',
        summary: 'Name a placement for a feedback project’s invitations',
        params: feedbackProjectParamsSchema,
        body: feedbackPlacementCreateRequestSchema,
        response: { 201: feedbackPlacementSchema },
      },
    },
    async (request, reply) => {
      const created = await projectService.createPlacement(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      );
      return reply.code(201).send(created);
    },
  );

  typedApp.delete(
    `${placements}/:placementId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'removeFeedbackPlacement',
        summary: 'Stop counting and listing a placement',
        params: feedbackPlacementParamsSchema,
        response: { 200: feedbackPlacementRemovalResponseSchema },
      },
    },
    (request) =>
      projectService.removePlacement(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  // Signing secrets: Admins only. A secret is in the creation
  // answer and nowhere else.
  const secrets = `${project}/signing-secrets`;

  typedApp.get(
    secrets,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'listFeedbackSigningSecrets',
        summary:
          "List a feedback project's signing secrets, by their last characters",
        params: feedbackProjectParamsSchema,
        response: { 200: feedbackSigningSecretListResponseSchema },
      },
    },
    (request) =>
      projectService.listSecrets(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  typedApp.post(
    secrets,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createFeedbackSigningSecret',
        summary: 'Create a signing secret, shown this once',
        params: feedbackProjectParamsSchema,
        response: { 201: feedbackSigningSecretCreatedSchema },
      },
    },
    async (request, reply) => {
      const created = await projectService.createSecret(
        organizationAdminContextOf(request),
        request.params,
      );
      return reply.code(201).send(created);
    },
  );

  typedApp.delete(
    `${secrets}/:secretId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'revokeFeedbackSigningSecret',
        summary: 'Revoke a signing secret',
        params: feedbackSigningSecretParamsSchema,
        response: { 200: feedbackSigningSecretRevocationResponseSchema },
      },
    },
    (request) =>
      projectService.revokeSecret(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  // The public routes: no sign-in, and only on the feedback hostname.
  const onFeedbackHost = { host: publicHost };
  // One limit per address across both ways of sending a report:
  // one hook, so one count.
  // A signed report's signature covers its body exactly as sent, so the JSON
  // parser keeps that text for the request before parsing it.
  const rawBodies = new WeakMap<FastifyRequest, string>();
  const jsonParser = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (request, body: string, done) => {
      rawBodies.set(request, body);
      // It answers through `done`, never through what it returns.
      void jsonParser(request, body, done);
    },
  );
  const addressLimit = app.rateLimit({
    max: REPORTS_PER_ADDRESS_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (request) => `feedback-address:${request.ip}`,
  });
  // The hosted form posts form fields. Parsed here, so only this module's
  // routes read them.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body: string, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body)));
    },
  );

  typedApp.get(
    '/v1/feedback/:slug',
    {
      constraints: onFeedbackHost,
      config: { unauthenticated: true },
      schema: {
        operationId: 'getFeedbackProjectCard',
        summary: 'Read a feedback card',
        description:
          'Whether a feedback project is accepting reports, the invitation it shows, and where and how an agent should send one.',
        params: feedbackSlugParamsSchema,
        response: { 200: feedbackProjectCardSchema },
      },
    },
    (request) => submissionService.card(request.params.slug),
  );

  typedApp.get(
    '/v1/feedback/:slug/schema',
    {
      constraints: onFeedbackHost,
      config: { unauthenticated: true },
      schema: {
        operationId: 'getFeedbackReportSchema',
        summary: 'Read the feedback schema',
        description:
          "The JSON Schema for a feedback project's reports, so an agent can shape what it tried, what happened and what was missing.",
        params: feedbackSlugParamsSchema,
        response: { 200: feedbackReportJsonSchemaSchema },
      },
    },
    (request) => submissionService.reportSchema(request.params.slug),
  );

  typedApp.post(
    '/v1/feedback/:slug/reports',
    {
      constraints: onFeedbackHost,
      bodyLimit: REPORT_BODY_LIMIT_BYTES,
      // Before the body is read: a flood from one address costs no parsing
      // and no database work.
      onRequest: addressLimit,
      config: { unauthenticated: true, ...authenticatedRateLimitedRouteConfig },
      schema: {
        operationId: 'submitFeedbackReport',
        summary: 'Submit a feedback report',
        description:
          'Send a feedback report for a project: what you tried, what happened, and what was confusing or missing along the way.',
        params: feedbackSlugParamsSchema,
        headers: feedbackSignatureHeadersSchema,
        body: feedbackReportSubmissionSchema,
        response: {
          200: feedbackReportReceiptSchema,
          201: feedbackReportReceiptSchema,
        },
      },
    },
    async (request, reply) => {
      // The schema takes both headers or neither.
      const timestamp = request.headers['feedback-timestamp'];
      const signature = request.headers['feedback-signature'];
      const outcome = await submissionService.submit(
        request.params.slug,
        request.body,
        timestamp !== undefined && signature !== undefined
          ? {
              timestamp,
              value: signature,
              rawBody: rawBodies.get(request),
            }
          : undefined,
      );
      switch (outcome.kind) {
        case 'accepted':
          return reply.code(201).send(outcome.receipt);
        case 'repeated':
          return reply.code(200).send(outcome.receipt);
        case 'limit_reached':
          reply.header('retry-after', String(outcome.retryAfterSeconds));
          throw new FeedbackProjectLimitReachedError();
      }
    },
  );
  // The hosted page and its text version: HTML
  // and Markdown, outside the API description. A slug has no dot, so `.md`
  // on the end can only mean the text version.
  typedApp.get(
    '/p/:slug',
    {
      constraints: onFeedbackHost,
      schema: {
        hide: true,
        params: feedbackPageParamsSchema,
        querystring: feedbackPageQuerySchema,
      },
    },
    async (request, reply) => {
      const text = request.params.slug.endsWith('.md');
      const slug = text
        ? request.params.slug.slice(0, -'.md'.length)
        : request.params.slug;
      const { invite, test } = request.query;
      // A HEAD is not a visit: link checkers and previews send it.
      const outcome = await submissionService.page(
        slug,
        request.method === 'GET' ? invite : undefined,
      );
      void reply.headers(PAGE_HEADERS);
      if (text) {
        void reply.type('text/markdown; charset=utf-8');
        switch (outcome.kind) {
          case 'unknown':
            return reply.code(404).send(`${UNKNOWN.sentence}\n`);
          case 'closed':
            return reply.code(403).send(`${CLOSED.sentence}\n`);
          case 'open':
            return reply.send(
              renderFeedbackText({ card: outcome.card, invite }),
            );
        }
      }
      void reply.type('text/html; charset=utf-8');
      switch (outcome.kind) {
        case 'unknown':
          return reply
            .code(404)
            .send(renderStatusPage(UNKNOWN.title, UNKNOWN.sentence));
        case 'closed':
          return reply
            .code(403)
            .send(renderStatusPage(CLOSED.title, CLOSED.sentence));
        case 'open':
          return reply.send(
            renderFeedbackPage({
              card: outcome.card,
              textUrl: textUrlOf(outcome.card.pageUrl, invite),
              invite,
              test: test === '1',
            }),
          );
      }
    },
  );

  typedApp.post(
    '/p/:slug',
    {
      constraints: onFeedbackHost,
      bodyLimit: REPORT_BODY_LIMIT_BYTES,
      onRequest: addressLimit,
      schema: {
        hide: true,
        params: feedbackPageParamsSchema,
        querystring: feedbackPageQuerySchema,
        body: feedbackFormBodySchema,
      },
    },
    async (request, reply) => {
      void reply.headers(PAGE_HEADERS).type('text/html; charset=utf-8');
      // The placement the page's address carried, unless the form sent its
      // own.
      const values = formValues({
        ...(request.query.invite === undefined
          ? {}
          : { invite: request.query.invite }),
        ...request.body,
      });
      const outcome = await submissionService.submitForm(
        request.params.slug,
        values,
      );
      switch (outcome.kind) {
        case 'unknown':
          return reply
            .code(404)
            .send(renderStatusPage(UNKNOWN.title, UNKNOWN.sentence));
        case 'closed':
          return reply
            .code(403)
            .send(renderStatusPage(CLOSED.title, CLOSED.sentence));
        case 'paused':
        case 'signed_only':
          return reply
            .code(403)
            .send(renderFeedbackPage(pageOf(outcome.card, values.invite)));
        case 'invalid':
          return reply.code(400).send(
            renderFeedbackPage({
              ...pageOf(outcome.card, values.invite),
              // A test sent back with errors stays a test.
              test: values.test === 'true',
              values,
              ...formErrorsOf(outcome.error),
            }),
          );
        case 'received':
          return reply.code(outcome.receipt.repeat ? 200 : 201).send(
            renderReceipt({
              card: outcome.card,
              textUrl: textUrlOf(outcome.card.pageUrl, values.invite),
              id: outcome.receipt.id,
              repeat: outcome.receipt.repeat,
            }),
          );
        case 'limit_reached':
          return reply
            .code(429)
            .header('retry-after', String(outcome.retryAfterSeconds))
            .send(renderStatusPage(LIMIT.title, LIMIT.sentence));
      }
    },
  );
  return Promise.resolve();
};

const UNKNOWN = {
  title: 'No feedback project here',
  sentence: UNKNOWN_PROJECT_SENTENCE,
} as const;
const CLOSED = {
  title: 'Not accepting reports',
  sentence: CLOSED_PROJECT_SENTENCE,
} as const;
const LIMIT = {
  title: 'Too many reports for now',
  sentence:
    'This feedback project has received as many reports as it accepts for now. Feedback is optional: try again later, or not at all.',
} as const;

/** What the hosted page needs to show a project's form. */
function pageOf(card: FeedbackProjectCard, invite: string | undefined) {
  return { card, textUrl: textUrlOf(card.pageUrl, invite), invite };
}

/** The text version's address, carrying the placement the link carried. */
function textUrlOf(pageUrl: string, invite: string | undefined): string {
  const url = new URL(`${pageUrl}.md`);
  if (invite !== undefined) url.searchParams.set('invite', invite);
  return url.toString();
}
