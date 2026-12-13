import {
  journeyAlertEmailsSchema,
  journeyAlertsBadgeResponseSchema,
  journeyAlertsReadQuerySchema,
  journeyAlertsReadResponseSchema,
  journeyAlertsSeenResponseSchema,
  journeyAlertStopJourneysQuerySchema,
  journeyAlertStopJourneysResponseSchema,
  journeyAlertStopParamsSchema,
  journeyAlertStateRequestSchema,
  journeyAlertStopStatusSchema,
  journeyAlertStopReadQuerySchema,
  journeyAlertStopReadResponseSchema,
  organizationParamsSchema,
  workspaceParamsSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  identityContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import type { JourneyAlertsService } from './service.js';

export interface JourneyAlertsRoutesOptions {
  readonly alerts: JourneyAlertsService;
}

/**
 * The Alerts page: every member of the workspace reads it. The
 * email switch is each person's own.
 */
export const journeyAlertsRoutes: FastifyPluginAsync<
  JourneyAlertsRoutesOptions
> = (app, { alerts }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/journey-alerts';

  typed.get(
    base,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listJourneyAlerts',
        summary:
          "Where agents in the workspace's traffic stopped in its jobs and outside them, in a period against the one before",
        params: workspaceParamsSchema,
        querystring: journeyAlertsReadQuerySchema,
        response: { 200: journeyAlertsReadResponseSchema },
      },
    },
    (request) =>
      alerts.read(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typed.get(
    `${base}/badge`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getJourneyAlertsBadge',
        summary:
          'Number of new journey alert stops stored since this member last opened Alerts',
        params: workspaceParamsSchema,
        response: { 200: journeyAlertsBadgeResponseSchema },
      },
    },
    (request) =>
      alerts.badge(organizationContextOf(request), request.params.workspaceId),
  );

  typed.get(
    `${base}/stops/:stopId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getJourneyAlertStop',
        summary:
          'One place agents stopped: its agents, the most recent journey and the replay',
        params: journeyAlertStopParamsSchema,
        querystring: journeyAlertStopReadQuerySchema,
        response: { 200: journeyAlertStopReadResponseSchema },
      },
    },
    (request) =>
      alerts.stop(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );

  const statusRoute = {
    config: { humanSessionRequired: true },
    preHandler: [app.requireOrganizationMember, app.requireHumanSession],
    schema: {
      params: journeyAlertStopParamsSchema,
      response: { 200: journeyAlertStopStatusSchema },
    },
  };

  typed.put(
    `${base}/stops/:stopId/state`,
    {
      ...statusRoute,
      schema: {
        ...statusRoute.schema,
        operationId: 'setJourneyAlertStopState',
        summary: 'Resolve or reopen an alert',
        body: journeyAlertStateRequestSchema,
      },
    },
    (request) =>
      alerts.changeStopStatus(
        organizationContextOf(request),
        request.params,
        request.body,
      ),
  );

  for (const { action, operationId, summary, muted } of [
    {
      action: 'mute',
      operationId: 'muteJourneyAlertStop',
      summary: 'Mute an alert for the workspace',
      muted: true,
    },
    {
      action: 'unmute',
      operationId: 'unmuteJourneyAlertStop',
      summary: 'Unmute an alert for the workspace',
      muted: false,
    },
  ]) {
    typed.post(
      `${base}/stops/:stopId/${action}`,
      {
        ...statusRoute,
        schema: { ...statusRoute.schema, operationId, summary },
      },
      (request) =>
        alerts.changeStopStatus(
          organizationContextOf(request),
          request.params,
          { muted },
        ),
    );
  }

  typed.get(
    `${base}/stops/:stopId/journeys`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listJourneyAlertStopJourneys',
        summary:
          'The journeys that stopped at one place in a period, the latest first',
        params: journeyAlertStopParamsSchema,
        querystring: journeyAlertStopJourneysQuerySchema,
        response: { 200: journeyAlertStopJourneysResponseSchema },
      },
    },
    (request) =>
      alerts.stopJourneys(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );

  typed.put(
    `${base}/seen`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'markJourneyAlertsSeen',
        summary: 'Mark the Alerts page seen, clearing its navigation badge',
        params: workspaceParamsSchema,
        response: { 200: journeyAlertsSeenResponseSchema },
      },
    },
    (request) =>
      alerts.markSeen(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.put(
    '/v1/organizations/:orgId/membership/journey-alert-emails',
    {
      preHandler: [app.requireActiveIdentity, app.requireHumanSession],
      schema: {
        operationId: 'setJourneyAlertEmails',
        summary: 'Turn your own journey alert emails on or off',
        params: organizationParamsSchema,
        body: journeyAlertEmailsSchema,
        response: { 200: journeyAlertEmailsSchema },
      },
    },
    (request) =>
      alerts.setEmails(
        identityContextOf(request),
        request.params.orgId,
        request.body,
      ),
  );

  return Promise.resolve();
};
