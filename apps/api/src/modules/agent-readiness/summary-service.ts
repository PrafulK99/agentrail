import type { SummaryFacts } from '@agentrail/agent-readiness';

import {
  SummaryProviderError,
  type SummaryWriter,
} from '../../ports/readiness-summary.js';
import { modelOf, type Routed } from './model-route.js';
import { ReadinessSettingNotSetError } from './setting-not-set-error.js';

/**
 * A scored scan's one-line summary: the model writes one sentence from the
 * facts code picked from the result, after scoring. A summary that cannot be
 * written leaves none, and the scan keeps its score.
 */

/** The sentence, or the failure behind a missing one, for the job to log and report. */
export type SummaryOutcome =
  | { readonly summary: string; readonly error: null }
  | {
      readonly summary: null;
      readonly error: SummaryProviderError | ReadinessSettingNotSetError;
    };

export interface ReadinessSummaryService {
  /**
   * One sentence. A provider failure no retry can fix -- or a retriable one
   * on the job's last attempt -- comes back as no summary, with the failure;
   * a retriable one before that is thrown, for the job to ask again.
   * Anything else is thrown.
   */
  write(facts: SummaryFacts, lastAttempt: boolean): Promise<SummaryOutcome>;
}

export function createReadinessSummaryService(deps: {
  /** The route, `provider:model`. */
  readonly model: string;
  readonly writer: Routed<SummaryWriter>;
}): ReadinessSummaryService {
  return {
    async write(facts, lastAttempt) {
      const { writer } = deps;
      if ('notSet' in writer)
        return {
          summary: null,
          error: new ReadinessSettingNotSetError(
            'Writing the readiness summary',
            writer.notSet,
          ),
        };
      try {
        return {
          summary: await writer.write(modelOf(deps.model), facts),
          error: null,
        };
      } catch (error: unknown) {
        if (!(error instanceof SummaryProviderError)) throw error;
        if (error.retriable && !lastAttempt) throw error;
        return { summary: null, error };
      }
    },
  };
}
