import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  JOURNEY_ALERTS_STOPS_ALREADY_SEEN,
  JOURNEY_ALERTS_SUMMARY_REQUESTED,
  journeyAlertsStopsAlreadySeenSchema,
  journeyAlertsSummaryRequestedSchema,
  SlackChannelUnavailableError,
  type FirstAlertService,
  type JourneyAlertsSummaryRequested,
  type JourneyAlertsSummaryService,
  type Summary,
  type WorkspaceScope,
} from '../../../modules/journey-alerts/index.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';
import { launchReplaysStep } from './replay.js';

/**
 * The daily summary's clock: 10:00 a.m. Pacific time, moving with daylight
 * saving. Inngest reads the `TZ=` prefix.
 */
export const JOURNEY_ALERTS_SUMMARY: ScheduledJob = {
  monitor: 'journey-alerts-summary',
  crontab: 'TZ=America/Los_Angeles 0 10 * * *',
};

const WORKSPACES_PER_PAGE = 500;

/** Posts a summary to Slack; a channel Slack would not post to is logged. */
async function postSummaryToSlack(
  inngest: Inngest,
  telemetry: Telemetry,
  summaries: JourneyAlertsSummaryService,
  summary: Summary,
) {
  const delivery = await withDatabaseErrorTranslation(() =>
    summaries.slack(summary),
  );
  if (delivery.kind === 'channel_unavailable') {
    const err = new SlackChannelUnavailableError(delivery);
    inngest.logger.error(
      { err, kind: summary.kind },
      'A journey alerts summary was not posted to Slack',
    );
    reportException(telemetry, err);
  }
  return delivery.kind;
}

const PACIFIC_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
});

/**
 * Every day at 10:00 Pacific: asks for a summary of each workspace with a
 * job or outside outcome in the last 48 hours. Each event's id holds the
 * workspace and the Pacific date, so a retried cron asks for no second
 * summary. The one read across workspaces; it reads scopes only.
 */
export function createJourneyAlertsSummarySweepFunction(
  inngest: Inngest,
  summaries: JourneyAlertsSummaryService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  now: () => Date = () => new Date(),
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-summary-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: JOURNEY_ALERTS_SUMMARY.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(JOURNEY_ALERTS_SUMMARY),
      );
      // One instant for every workspace, kept across retries.
      const at = await step.run('now', () => now().toISOString());
      const date = PACIFIC_DATE.format(new Date(at));
      let after: string | null = null;
      let workspaces = 0;
      for (let index = 0; ; index += 1) {
        const page = { after, limit: WORKSPACES_PER_PAGE, at: new Date(at) };
        // Sequential: each page starts after the last workspace of the one before.
        // eslint-disable-next-line no-await-in-loop
        const scopes: WorkspaceScope[] = await step.run(
          `find-workspaces-${String(index)}`,
          () =>
            withDatabaseErrorTranslation(() =>
              summaries.workspacesToSummarize(page),
            ),
        );
        if (scopes.length > 0)
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `ask-for-summaries-${String(index)}`,
            scopes.map((scope) => {
              const data: JourneyAlertsSummaryRequested = {
                schemaVersion: 1,
                ...scope,
                at,
              };
              return {
                id: `summary:${scope.workspaceId}:${date}`,
                name: JOURNEY_ALERTS_SUMMARY_REQUESTED,
                data,
              };
            }),
          );
        workspaces += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < WORKSPACES_PER_PAGE || last === undefined) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(JOURNEY_ALERTS_SUMMARY, checkInId);
      });
      return { workspaces };
    },
  );
}

/**
 * One workspace's summary: what changed, then the email and the Slack
 * message, each its own step. Nothing changed, nothing is sent.
 */
export function createJourneyAlertsSummaryFunction(
  inngest: Inngest,
  summaries: JourneyAlertsSummaryService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-summary',
      retries: 4,
      triggers: [{ event: JOURNEY_ALERTS_SUMMARY_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = journeyAlertsSummaryRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A journey alerts summary was asked for with an event that names no workspace',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, at } = parsed.data;
      const read = await step.run('read', () =>
        withDatabaseErrorTranslation(() =>
          summaries.read({ orgId, workspaceId }, new Date(at)),
        ),
      );
      if (read === null) return { outcome: 'unchanged' as const };
      const summary: Summary = read;
      const email = await step.run('email', () =>
        withDatabaseErrorTranslation(() => summaries.email(summary)),
      );
      const slack = await step.run('slack', () =>
        postSummaryToSlack(inngest, telemetry, summaries, summary),
      );
      return { outcome: 'sent' as const, emailed: email.sentTo, slack };
    },
  );
}

/**
 * The stops a workspace's first pass stored, in one message headed "Agents
 * already stop at these steps" instead of a first alert each: decide and
 * store each stop's replay so the page and the message say why none runs,
 * read their numbers, send the email and the Slack message, then launch the
 * replays no reason stops, each its own step. The launch comes last, so a
 * launch that fails never holds the message back.
 */
export function createJourneyAlertsAlreadySeenFunction(
  inngest: Inngest,
  alerts: FirstAlertService,
  summaries: JourneyAlertsSummaryService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-already-seen',
      retries: 4,
      triggers: [{ event: JOURNEY_ALERTS_STOPS_ALREADY_SEEN }],
    },
    async ({ event, step }) => {
      const parsed = journeyAlertsStopsAlreadySeenSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'The stops a first journey alerts pass found were sent with an event that names none',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, stopIds } = parsed.data;
      const scope = { orgId, workspaceId };
      const replay = await step.run('replay-decision', () =>
        withDatabaseErrorTranslation(() =>
          alerts.decideReplays(scope, stopIds),
        ),
      );
      // The replays about to launch read as running in the message.
      const read = await step.run('read', () =>
        withDatabaseErrorTranslation(() =>
          summaries.readAlreadySeen(scope, stopIds, replay.toLaunch),
        ),
      );
      let sent: {
        emailed: number;
        slack: Awaited<ReturnType<typeof postSummaryToSlack>>;
      } | null = null;
      if (read !== null) {
        const summary: Summary = read;
        const email = await step.run('email', () =>
          withDatabaseErrorTranslation(() => summaries.email(summary)),
        );
        const slack = await step.run('slack', () =>
          postSummaryToSlack(inngest, telemetry, summaries, summary),
        );
        sent = { emailed: email.sentTo, slack };
      }
      // After every channel: a replay launch that fails never holds back
      // the message, and the stops already hold the Slack thread it replies in.
      const launched =
        replay.toLaunch.length === 0
          ? 0
          : await step.run('launch-replays', () =>
              launchReplaysStep(inngest, alerts, scope, replay.toLaunch),
            );
      return sent === null
        ? { outcome: 'nothing_to_send' as const, launched }
        : { outcome: 'sent' as const, ...sent, launched };
    },
  );
}
