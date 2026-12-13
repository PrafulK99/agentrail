import type { DatabaseRuntime } from '@agentrail/db';
import {
  AGENT_JOURNEY_TOKEN_MARGIN_SECONDS,
  mintAgentJourneyToken,
} from '@agentrail/simulation-tokens';

import {
  JourneySandboxStartError,
  type JourneySandboxes,
} from '../../ports/journey-sandbox.js';
import type { RecorderProgram } from './recorder-program.js';
import {
  endJourney,
  findJourneyState,
  lockWaitingJourney,
  markRunning,
} from './repository.js';
import { agentPromptOf, JOURNEY_AGENT, questionOf } from './tasks.js';

/** What Claude Code holds for a key: worth nothing, replaced on the way out. */
const BROKERED_KEY_STAND_IN = 'sk-ant-replaced-by-the-sandbox-network';

/** Why a started journey ended failed: our own sentences. */

export const JOURNEY_CAUSES = {
  removed: 'The company was removed before its journey started.',
  notStarted: "The journey's sandbox could not be started.",
  silent: 'The sandbox stopped without reporting an end.',
} as const;

type StartOutcome =
  /**
   * Running: started now, or by an earlier try of this start that did not
   * finish (a deploy, say). Either way the check after the time limit runs,
   * so a journey whose sandbox never reported ends.
   */
  | { readonly kind: 'started' }
  /** Not waiting or running: ended by the hourly job, or already ended. */
  | { readonly kind: 'skipped' }
  /**
   * Ended failed before it ran. With `error`, its sandbox could not be
   * started and may exist half set up: the caller reports the error, then
   * calls `stop`.
   */
  | { readonly kind: 'ended'; readonly cause: string; readonly error?: Error };

/** Running a journey: its start, and its check once its time limit has passed. */
export interface JourneyRunService {
  start(journeyId: string): Promise<StartOutcome>;
  /**
   * Stops the sandbox of a journey that could not be started. Separate from
   * `start` so a stop that fails too -- a revoked token refuses both -- cannot
   * hide the start's error.
   */
  stop(journeyId: string): Promise<void>;
  /**
   * After the sandbox's time limit: a journey still running never reported
   * its end, so it ends failed. Its sandbox is stopped either way.
   */
  check(journeyId: string): Promise<{ readonly endedSilent: boolean }>;
}

export function createJourneyRunService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly sandboxes: JourneySandboxes;
  readonly recorder: RecorderProgram;
  /** Signs journey tokens; held by this API alone. */
  readonly reportSecret: string;
  /** This API's origin, as the sandbox reaches it. */
  readonly publicUrl: string;
  readonly anthropicApiKey: string;
  /** The sandbox's own time limit: the token lasts as long. */
  readonly timeLimitMs: number;
  readonly now?: () => Date;
}): JourneyRunService {
  const now = deps.now ?? (() => new Date());

  const fail = (journeyId: string, cause: string) =>
    endJourney(deps.database, {
      journeyId,
      ending: 'failed',
      cause,
      agentVersion: null,
      costUsd: null,
      now: now(),
    });

  return {
    async start(journeyId) {
      const at = now();
      const claimed = await deps.database.transaction().execute(async (tx) => {
        const journey = await lockWaitingJourney(tx, journeyId);
        if (!journey || journey.company.removed) return journey;
        const question = questionOf(journey.task, journey.company);
        await markRunning(tx, { journeyId, prompt: question, now: at });
        return { ...journey, question };
      });
      if (!claimed) {
        // Never a second sandbox: a journey already running is only checked.
        const journey = await findJourneyState(deps.database, journeyId);
        return { kind: journey?.state === 'running' ? 'started' : 'skipped' };
      }
      if (!('question' in claimed)) {
        await fail(journeyId, JOURNEY_CAUSES.removed);
        return { kind: 'ended', cause: JOURNEY_CAUSES.removed };
      }
      const token = mintAgentJourneyToken({
        secret: deps.reportSecret,
        journeyId,
        expiresAt: new Date(
          at.getTime() +
            deps.timeLimitMs +
            AGENT_JOURNEY_TOKEN_MARGIN_SECONDS * 1000,
        ),
      });
      try {
        await deps.sandboxes.start({
          journeyId,
          program: deps.recorder,
          environment: {
            PROMPT: agentPromptOf(
              claimed.task,
              claimed.question,
              claimed.company,
            ),
            MODEL: JOURNEY_AGENT.model,
            REPORT_URL: new URL(
              `/internal/agent-journeys/${journeyId}/record`,
              deps.publicUrl,
            ).href,
            REPORT_TOKEN: token,
            // Claude Code will not start without a key; the sandbox's network
            // replaces this one with ours on every call to Anthropic.
            ANTHROPIC_API_KEY: BROKERED_KEY_STAND_IN,
          },
          credentialHeaders: {
            'api.anthropic.com': { 'x-api-key': deps.anthropicApiKey },
          },
        });
      } catch (error) {
        if (!(error instanceof JourneySandboxStartError)) throw error;
        await fail(journeyId, JOURNEY_CAUSES.notStarted);
        return { kind: 'ended', cause: JOURNEY_CAUSES.notStarted, error };
      }
      return { kind: 'started' };
    },

    stop: (journeyId) => deps.sandboxes.stop(journeyId),

    async check(journeyId) {
      // Ends only a journey not ended yet: one that reported its end keeps it.
      const ended = await fail(journeyId, JOURNEY_CAUSES.silent);
      await deps.sandboxes.stop(journeyId);
      return { endedSilent: ended };
    },
  };
}
