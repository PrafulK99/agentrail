import { requestText } from '../../base/driver/http.ts';
import type { CursorTurnUsage } from './adapter.ts';

/** The wait grows by this much per try, up to three times it: the gateway's own. */
const BACKOFF_MS = 2_000;
const LONGEST_WAIT_IN_BACKOFFS = 3;

/**
 * Sends each Cursor turn's usage to `POST <base URL>/usage` at the credential
 * gateway, with the run's token in the base URL, as a persona question goes.
 * The gateway sends it on to the control plane under the turn's request id,
 * so a report sent again counts once. One the gateway cannot take, or that
 * cannot reach it, is sent again until it is taken or refused, as the
 * gateway's own reports are; a refused one is noted, and its turn's spend is
 * lost. `model` is the run's model, the name its price is read by. Measured
 * on 2026-11-21: `--model composer-2.5` runs as "Composer 2.5" (Standard),
 * and `composer-2.5-fast` as "Composer 2.5 Fast".
 */
export function usageReporter(options: {
  readonly base: string;
  readonly model: string;
  readonly note: (text: string) => void;
  /** Injected so a test can wait less. */
  readonly backoffMs?: number;
}): (usage: CursorTurnUsage) => Promise<void> {
  const backoffMs = options.backoffMs ?? BACKOFF_MS;
  return async (usage) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const answer = await requestText(`${options.base}/usage`, 'POST', {
          model: options.model,
          ...usage,
        });
        if (answer.status >= 200 && answer.status < 300) return;
        if (answer.status >= 400 && answer.status < 500) {
          options.note(
            `the gateway refused cursor's usage for ${usage.requestId}: ${String(answer.status)} ${answer.body}`,
          );
          return;
        }
        options.note(
          `the gateway answered ${String(answer.status)} to cursor's usage for ${usage.requestId}; sending it again`,
        );
      } catch (error: unknown) {
        // No connection or a broken one: Node's system errors, which carry a
        // code. Anything else is a fault of ours and is raised.
        if (!(error instanceof Error && 'code' in error)) throw error;
        options.note(
          `cursor's usage for ${usage.requestId} could not reach the gateway: ${error.message}; sending it again`,
        );
      }
      await new Promise((resolve) => {
        setTimeout(
          resolve,
          backoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        );
      });
    }
  };
}
