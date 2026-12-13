import type { Logger } from 'inngest';

import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import { ModelProviderError } from '../../../ports/model-client.js';

export interface JudgingJob {
  readonly logger: Logger;
  readonly telemetry: Telemetry;
}

/**
 * A judging failure the job keeps or retries. A provider failure a retry may
 * fix is a warning while Inngest asks again; the failed-job reporter reports
 * it once retries are spent. Everything else is kept as a value -- a provider
 * refusal, an answer that failed its check, a run with no record -- so nothing else would tell anyone: it
 * is logged whole, with a provider's own request id, and reported every time.
 */
export function noteJudgingFailure(error: Error, job: JudgingJob): void {
  if (error instanceof ModelProviderError && error.retriable) {
    job.logger.warn({ err: error }, 'Simulation judging provider failed');
    return;
  }
  job.logger.error({ err: error }, 'Simulation judging failed');
  reportException(job.telemetry, error);
}
