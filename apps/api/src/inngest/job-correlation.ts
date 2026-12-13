import { Middleware } from 'inngest';
import type { Logger } from 'pino';

import {
  currentCorrelation,
  withCorrelation,
  type Correlation,
} from '../observability/correlation.js';

/**
 * The Inngest session that carries the user request a chain of runs started
 * from. Inngest groups runs by it, and copies it from a run onto every event
 * the run sends.
 */
export const REQUEST_SESSION = 'request_id';

/**
 * The session that carries who made that request, the same way: a job a
 * person started names them on every report, without each event's own data
 * saying who it is for.
 */
export const USER_SESSION = 'user_id';

/** The event Inngest runs a job's `onFailure` with; the job's own is inside. */
const FUNCTION_FAILED = 'inngest/function.failed';

function field(data: unknown, key: string): unknown {
  return typeof data === 'object' && data !== null
    ? Reflect.get(data, key)
    : undefined;
}

/** A string field of an event's data, when the event has one. */
function stringField(data: unknown, key: string): string | undefined {
  const value = field(data, key);
  return typeof value === 'string' ? value : undefined;
}

type RunArgs = Middleware.OnRunCompleteArgs;

/**
 * The data of the event a run is about. A failure handler runs on Inngest's
 * own event, which carries the failed run's event inside it.
 */
function triggerData(ctx: RunArgs['ctx']): unknown {
  return ctx.event.name === FUNCTION_FAILED
    ? field(field(ctx.event.data, 'event'), 'data')
    : ctx.event.data;
}

/**
 * A run's ids: the job, the run, the tenant and the record its event names,
 * and the request and person its chain started from, which a scheduled job
 * has none of.
 */
export function runCorrelation({
  ctx,
  fn,
}: Pick<RunArgs, 'ctx' | 'fn'>): Correlation {
  const data = triggerData(ctx);
  const requestId = ctx.sessions?.[REQUEST_SESSION];
  const userId = ctx.sessions?.[USER_SESSION];
  const ids = {
    // A run truth join names the run's tenancy as such: the capture's is the
    // other one.
    orgId: stringField(data, 'orgId') ?? stringField(data, 'runOrgId'),
    workspaceId:
      stringField(data, 'workspaceId') ?? stringField(data, 'runWorkspaceId'),
    scanId: stringField(data, 'scanId'),
    journeyId: stringField(data, 'journeyId'),
    conversationId: stringField(data, 'conversationId'),
    // In our events `runId` is always a simulation run (the judging events);
    // the job's own run is Inngest's, below.
    simulationRunId: stringField(data, 'runId'),
  };
  return {
    job: fn.id(),
    runId: ctx.runId,
    ...(requestId ? { requestId } : {}),
    ...(userId ? { userId } : {}),
    ...Object.fromEntries(
      Object.entries(ids).filter(([, value]) => value !== undefined),
    ),
  };
}

/**
 * Carries a request's id into the background work it starts, and gives that
 * work the same ids on every log line: one search by the id a user reports
 * finds the request and every run that came of it.
 */
// Its lines are written inside the run's ids, so the logger adds them as it
// does to every other line.
export function createJobCorrelation(logger: Logger) {
  return class JobCorrelation extends Middleware.BaseMiddleware {
    readonly id = 'job-correlation';

    // A request names itself, and the person who made it, on the events it
    // sends. A run's own sends are left to Inngest, which copies the run's
    // sessions onto them.
    override transformSendEvent(
      arg: Middleware.TransformSendEventArgs,
    ): Middleware.TransformSendEventArgs {
      const correlation = currentCorrelation();
      const requestId = correlation?.requestId;
      if (!requestId || correlation.job) return arg;
      const sessions = {
        [REQUEST_SESSION]: requestId,
        ...(correlation.userId ? { [USER_SESSION]: correlation.userId } : {}),
      };
      return {
        ...arg,
        events: arg.events.map((event) =>
          event.meta?.sessions?.[REQUEST_SESSION]
            ? event
            : {
                ...event,
                meta: {
                  ...event.meta,
                  sessions: { ...event.meta?.sessions, ...sessions },
                },
              },
        ),
      };
    }

    override wrapFunctionHandler({
      ctx,
      fn,
      next,
    }: Middleware.WrapFunctionHandlerArgs): Promise<unknown> {
      return withCorrelation(runCorrelation({ ctx, fn }), () => next());
    }

    // The engine runs steps apart from the function body, so each step is
    // given the run's ids again; most of a job's work happens in them.
    override wrapStepHandler({
      ctx,
      fn,
      next,
    }: Middleware.WrapStepHandlerArgs): Promise<unknown> {
      return withCorrelation(runCorrelation({ ctx, fn }), () => next());
    }

    // Every failed step attempt, so retries show; the last one is also
    // reported by the failed-job reporter.
    override onStepError({
      ctx,
      fn,
      error,
      isFinalAttempt,
    }: Middleware.OnStepErrorArgs): void {
      withCorrelation(runCorrelation({ ctx, fn }), () => {
        const record = { err: error, finalAttempt: isFinalAttempt };
        if (isFinalAttempt) logger.error(record, 'job step failed');
        else logger.warn(record, 'job step failed');
      });
    }

    override onRunComplete({ ctx, fn }: Middleware.OnRunCompleteArgs): void {
      withCorrelation(runCorrelation({ ctx, fn }), () => {
        logger.info('job run finished');
      });
    }

    // Every failed attempt of the function body itself (a step's failures
    // are logged above), so retries show; the last one is also reported by
    // the failed-job reporter.
    override onRunError({
      ctx,
      fn,
      error,
      isFinalAttempt,
    }: Middleware.OnRunErrorArgs): void {
      withCorrelation(runCorrelation({ ctx, fn }), () => {
        const record = { err: error, finalAttempt: isFinalAttempt };
        if (isFinalAttempt) logger.error(record, 'job run failed');
        else logger.warn(record, 'job run failed');
      });
    }
  };
}
