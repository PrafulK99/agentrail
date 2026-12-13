import { Writable } from 'node:stream';

import { InngestTestEngine } from '@inngest/test';
import { Inngest, type Middleware } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createJobCorrelation } from '../../src/inngest/job-correlation.js';
import {
  currentCorrelation,
  withCorrelation,
} from '../../src/observability/correlation.js';
import { createLogger } from '../../src/observability/logger.js';

const REQUEST_ID = '8130abda-cc17-4310-912a-ca5bb15c9494';
const RUN_ID = '01K6Y2Q8ZJ3W4X5Y6Z7A8B9C0D';
const USER_ID = 'c7e4a2b9-1d3f-4e6a-8b5c-0f9e2d1a7b34';

function middleware() {
  const records: Record<string, unknown>[] = [];
  const logger = createLogger(
    { appEnv: 'dev' },
    new Writable({
      write(chunk, _encoding, callback) {
        records.push(JSON.parse((chunk as Buffer).toString()) as never);
        callback();
      },
    }),
  );
  const JobCorrelation = createJobCorrelation(logger);
  return {
    hooks: new JobCorrelation({
      client: new Inngest({ id: 'job-correlation-test', isDev: true }),
    }),
    records,
  };
}

/** A run of `onboarding-research`, started from REQUEST_ID's request. */
const run = {
  ctx: {
    event: { name: 'onboarding/research.requested', data: { orgId: 'org-1' } },
    runId: RUN_ID,
    sessions: { request_id: REQUEST_ID },
  },
  fn: { id: () => 'onboarding-research' },
} as unknown as Pick<Middleware.OnRunCompleteArgs, 'ctx' | 'fn'>;

// One search by the id a user reports finds the request and every run that
// came of it: the request names itself on what it sends, and each run carries
// that id, its job and its run on every line.
describe('job correlation', () => {
  it('names the request on an event sent while serving it', () => {
    const { hooks } = middleware();

    const sent = withCorrelation({ requestId: REQUEST_ID }, () =>
      hooks.transformSendEvent({
        events: [{ name: 'onboarding/research.requested', data: {} }],
        fn: null,
      }),
    );

    expect(sent.events[0]?.meta).toEqual({
      sessions: { request_id: REQUEST_ID },
    });
  });

  it('names the person who made the request on what it sends', () => {
    const { hooks } = middleware();

    const sent = withCorrelation(
      { requestId: REQUEST_ID, userId: USER_ID, orgId: 'org-1' },
      () =>
        hooks.transformSendEvent({
          events: [{ name: 'onboarding/research.requested', data: {} }],
          fn: null,
        }),
    );

    expect(sent.events[0]?.meta).toEqual({
      sessions: { request_id: REQUEST_ID, user_id: USER_ID },
    });
  });

  it.each([
    {
      what: 'a scan',
      event: {
        name: 'agent-readiness/scan.reported',
        data: { scanId: 'scan-1' },
      },
      ids: { scanId: 'scan-1' },
    },
    {
      what: 'a journey',
      event: {
        name: 'agent-journeys/journey.waiting',
        data: { journeyId: 'journey-1' },
      },
      ids: { journeyId: 'journey-1' },
    },
    {
      // The judging event's `runId` is the simulation run, never Inngest's.
      what: 'a simulation run',
      event: {
        name: 'simulation/run.judging-requested',
        data: { runId: 'sim-run-1' },
      },
      ids: { simulationRunId: 'sim-run-1' },
    },
    {
      // Fails if a failed join's report loses its run's organization and
      // workspace: a run truth event names two tenancies' worth of ids.
      what: 'a run truth join',
      event: {
        name: 'journey-run-truth/join.requested',
        data: { runOrgId: 'org-1', runWorkspaceId: 'ws-1', runId: 'sim-run-1' },
      },
      ids: {
        orgId: 'org-1',
        workspaceId: 'ws-1',
        simulationRunId: 'sim-run-1',
      },
    },
    {
      // A failure handler runs on Inngest's own event, the job's inside it.
      what: "a failure handler's run",
      event: {
        name: 'inngest/function.failed',
        data: {
          error: { message: 'failed' },
          event: {
            name: 'agent-readiness/scan.reported',
            data: { orgId: 'org-1', workspaceId: 'ws-1', scanId: 'scan-1' },
          },
        },
      },
      ids: { orgId: 'org-1', workspaceId: 'ws-1', scanId: 'scan-1' },
    },
  ])('names the record its event is about: $what', async ({ event, ids }) => {
    const { hooks } = middleware();

    const seen = await hooks.wrapFunctionHandler({
      ctx: { event, runId: RUN_ID, sessions: {} },
      fn: { id: () => 'a-job' },
      next: () => Promise.resolve(currentCorrelation()),
    } as unknown as Middleware.WrapFunctionHandlerArgs);

    expect(seen).toEqual({ job: 'a-job', runId: RUN_ID, ...ids });
  });

  it("leaves a run's own sends to Inngest, which copies the run's sessions", () => {
    const { hooks } = middleware();
    const events = [{ name: 'simulations/setup.finished', data: {} }];

    const sent = withCorrelation(
      { requestId: REQUEST_ID, job: 'onboarding-research', runId: RUN_ID },
      () => hooks.transformSendEvent({ events, fn: null }),
    );

    expect(sent.events).toBe(events);
  });

  it("runs a job inside its run's ids", async () => {
    const { hooks } = middleware();

    const seen = await hooks.wrapFunctionHandler({
      ...run,
      next: () => Promise.resolve(currentCorrelation()),
    });

    expect(seen).toEqual({
      job: 'onboarding-research',
      runId: RUN_ID,
      requestId: REQUEST_ID,
      orgId: 'org-1',
    });
  });

  it('logs one line when a run finishes', () => {
    const { hooks, records } = middleware();

    hooks.onRunComplete({ ...run, output: undefined });

    expect(records).toEqual([
      expect.objectContaining({
        msg: 'job run finished',
        job: 'onboarding-research',
        runId: RUN_ID,
        requestId: REQUEST_ID,
      }),
    ]);
  });
});

describe('a job run through the engine', () => {
  // Most of a job's work runs inside its steps, which the engine runs apart
  // from the function body: the run's ids must reach them too.
  it("gives its steps the run's ids", async () => {
    const records: unknown[] = [];
    const inngest = new Inngest({
      id: 'job-correlation-engine-test',
      isDev: true,
      logger: pino({ enabled: false }),
      middleware: [createJobCorrelation(pino({ enabled: false }))],
    });
    const fn = inngest.createFunction(
      { id: 'correlated-job', triggers: [{ event: 'test/correlated' }] },
      async ({ step }) => {
        records.push(await step.run('read-ids', () => currentCorrelation()));
      },
    );

    // As served: the HTTP request to /api/inngest has ids of its own.
    await withCorrelation({ requestId: 'serve-request' }, () =>
      new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            name: 'test/correlated',
            data: { orgId: 'org-1' },
            meta: { sessions: { request_id: REQUEST_ID } },
          },
        ],
      }),
    );

    expect(records).toEqual([
      expect.objectContaining({
        job: expect.stringContaining('correlated-job') as string,
        requestId: REQUEST_ID,
        orgId: 'org-1',
      }),
    ]);
  });
});
