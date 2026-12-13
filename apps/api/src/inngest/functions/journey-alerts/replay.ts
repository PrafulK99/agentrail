import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  SlackChannelUnavailableError,
  type FirstAlertService,
  type ReplayExplanationService,
  type WorkspaceScope,
} from '../../../modules/journey-alerts/index.js';
import {
  RUN_JUDGED,
  runJudgedSchema,
} from '../../../modules/simulation-judging/judging-events.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * The `launch-replays` step both first-alert functions run: launches the
 * replays no reason stops. A replay that still cannot start (no selectable
 * agent model, no version in use, no scenarios, simulations not configured
 * here) is a normal state, not a failure: its stop keeps no replay state,
 * and it is logged so it can be found. Returns how many launched.
 */
export async function launchReplaysStep(
  inngest: Inngest,
  alerts: FirstAlertService,
  scope: WorkspaceScope,
  stopIds: readonly string[],
): Promise<number> {
  const outcome = await withDatabaseErrorTranslation(() =>
    alerts.launchReplays(scope, stopIds),
  );
  for (const notLaunched of outcome.notLaunched)
    inngest.logger.info(
      { ...scope, ...notLaunched },
      'A journey alert replay could not start',
    );
  return outcome.launched.length;
}

/**
 * A replay's explanation: on every judged run, finds the stop whose replay holds it;
 * once every run of that replay is judged, stores the explanation and the
 * finished state in one write, then replies in the first alert's Slack
 * thread. Each is its own step, so a Slack failure retries the reply only.
 * A second judged event for a finished replay finds it finished and does
 * nothing.
 */
export function createJourneyAlertsReplayJudgedFunction(
  inngest: Inngest,
  replays: ReplayExplanationService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-replay-judged',
      retries: 4,
      triggers: [{ event: RUN_JUDGED }],
    },
    async ({ event, step }) => {
      const parsed = runJudgedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A judged run was sent to journey alerts with an event that names no run',
          { cause: parsed.error },
        );
      const { orgId, workspaceId, runId } = parsed.data;
      const scope = { orgId, workspaceId };
      const judged = await step.run('store', () =>
        withDatabaseErrorTranslation(() => replays.explain(scope, runId)),
      );
      if (judged.kind !== 'stored') return { outcome: judged.kind };
      const reply = await step.run('reply', async () => {
        const delivery = await withDatabaseErrorTranslation(() =>
          replays.reply(scope, judged.stopId),
        );
        if (delivery.kind === 'channel_unavailable') {
          const err = new SlackChannelUnavailableError(delivery);
          inngest.logger.error(
            { err, stopId: judged.stopId },
            'A journey alert replay reply was not posted to Slack',
          );
          reportException(telemetry, err);
        }
        return delivery.kind;
      });
      return { outcome: judged.state, reply };
    },
  );
}
