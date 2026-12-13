import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  JOURNEY_ALERTS_STOPS_FIRST_SEEN,
  journeyAlertsStopsFirstSeenSchema,
  SlackChannelUnavailableError,
  type FirstAlert,
  type FirstAlertService,
} from '../../../modules/journey-alerts/index.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';
import { launchReplaysStep } from './replay.js';

/**
 * The first alert for the new stops one pass found, in one run per
 * `stops.first-seen` event: read what it says about every listed stop, email
 * the Admins once, decide each stop's replay, post one Slack message, then
 * launch the replays no reason stops. Each is its own step, so a Slack
 * failure retries the post only and never sends the email again. The
 * replay is decided before the post, so a Slack failure that is not
 * retried leaves it recorded; it launches after every channel, so a launch
 * that fails never holds an alert back. A Slack channel that is gone is
 * recorded on the stops, not thrown: no retry fixes it.
 */
export function createJourneyAlertsFirstAlertFunction(
  inngest: Inngest,
  alerts: FirstAlertService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-first-alert',
      retries: 4,
      triggers: [{ event: JOURNEY_ALERTS_STOPS_FIRST_SEEN }],
    },
    async ({ event, step }) => {
      const parsed = journeyAlertsStopsFirstSeenSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A first journey alert was asked for with an event that names no stop',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, stopIds } = parsed.data;
      const scope = { orgId, workspaceId };
      const read = await step.run('read', () =>
        withDatabaseErrorTranslation(() => alerts.read(scope, stopIds)),
      );
      if (read === null) return { outcome: 'workspace_gone' as const };
      // The step's saved result is the alert as JSON, which it is already.
      const alert: FirstAlert = read;
      const email = await step.run('email', () =>
        withDatabaseErrorTranslation(() => alerts.email(alert)),
      );
      // Before Slack: a Slack answer no retry fixes (a revoked token) fails
      // the run, and the stops must still say why no replay runs.
      const replay = await step.run('replay-decision', () =>
        withDatabaseErrorTranslation(() =>
          alerts.decideReplays(scope, stopIds),
        ),
      );
      const slack = await step.run('slack', async () => {
        const delivery = await withDatabaseErrorTranslation(() =>
          alerts.slack(alert),
        );
        if (delivery.kind === 'channel_unavailable') {
          const err = new SlackChannelUnavailableError(delivery);
          inngest.logger.error(
            { err, stopIds },
            'A first journey alert was not posted to Slack',
          );
          reportException(telemetry, err);
        }
        return delivery.kind;
      });
      // After every channel: a replay launch that fails never holds back
      // the alert, and the stops already hold the Slack thread it replies in.
      const launched =
        replay.toLaunch.length === 0
          ? 0
          : await step.run('launch-replays', () =>
              launchReplaysStep(inngest, alerts, scope, replay.toLaunch),
            );
      return {
        outcome: 'sent' as const,
        stops: stopIds.length,
        emailed: email.sentTo,
        launched,
        slack,
      };
    },
  );
}
