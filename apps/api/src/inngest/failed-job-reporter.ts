import { Middleware, StepError } from 'inngest';

import { reportException, type Telemetry } from '../observability/reporter.js';
import { runCorrelation } from './job-correlation.js';

/**
 * Reports a background job that failed for good to Sentry, once, from the
 * request in which it failed.
 *
 * The Inngest SDK catches every error a job throws and hands it back to
 * Inngest to retry, so without this only Inngest's dashboard ever sees it.
 * An attempt Inngest will retry is not a failure yet; only the final one is
 * reported, when retries are exhausted or the error is non-retriable.
 *
 * A step that fails for good is reported by onStepError, with its own error.
 * The run then fails as well, with a StepError wrapping that same error, so
 * onRunError reports only what was thrown outside a step.
 */
export function createFailedJobReporter(
  telemetry: Telemetry,
): Middleware.Class {
  // Inngest calls these after the run, outside its ids, so the report is
  // given the run's ids -- the job, the run, the tenant and record its event
  // names, the request and person its chain started from.
  const report = (
    error: unknown,
    args: Pick<Middleware.OnRunErrorArgs, 'ctx' | 'fn'>,
  ): void => {
    reportException(telemetry, error, runCorrelation(args));
  };

  return class FailedJobReporter extends Middleware.BaseMiddleware {
    readonly id = 'failed-job-reporter';

    override onStepError({
      ctx,
      error,
      fn,
      isFinalAttempt,
    }: Middleware.OnStepErrorArgs): void {
      if (isFinalAttempt) report(error, { ctx, fn });
    }

    override onRunError({
      ctx,
      error,
      fn,
      isFinalAttempt,
    }: Middleware.OnRunErrorArgs): void {
      if (isFinalAttempt && !(error instanceof StepError)) {
        report(error, { ctx, fn });
      }
    }
  };
}
