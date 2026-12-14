import { alertsClient } from '../../../support/alerts-inngest.js';
import { duePassEventOf } from '../../../../src/modules/journey-alerts/events.js';
import type { DatabaseRuntime } from '@agentrail/db';
import { InngestTestEngine, mockCtx } from '@inngest/test';
import { Inngest, type InngestFunction } from 'inngest';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createJourneyLinkingFunctions } from '../../../../src/inngest/functions/index.js';
import {
  createJourneyLinkingFunction,
  createJourneyLinkingContinuationFunction,
} from '../../../../src/inngest/functions/journey-linking/link.js';
import { createJourneyLinkingSweepFunction } from '../../../../src/inngest/functions/journey-linking/sweep.js';
import type {
  JourneyLinkingService,
  LinkAttempt,
  LinkOutcome,
  WorkspacePage,
  WorkspaceScope,
} from '../../../../src/modules/journey-linking/index.js';
import type { LinkPhases } from '../../../../src/modules/journey-linking/service.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import type { LinkingEngine } from '../../../../src/ports/linking-engine.js';

const SCOPE: WorkspaceScope = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};

// Inngest normally completes the sleep before calling the next step.
const COLLECTED_ARRIVALS = { id: 'collect-arrivals', handler: () => null };

function inngest() {
  return new Inngest({
    id: 'journey-linking-test',
    logger: pino({ enabled: false }),
  });
}

const PHASES: LinkPhases = {
  readNewEventsMs: 1,
  readReachableMs: 1,
  readMembersMs: 1,
  readSnapshotsMs: 1,
  linkWorkerMs: 1,
};

function linked(
  runId: string,
  hasMoreCalls: boolean,
  timings = { readLinkMs: 1, writeTxMs: 1 },
  writes = { unchangedJourneys: 0, deletedJourneys: 0, insertedJourneys: 1 },
  phases = PHASES,
): LinkOutcome {
  return {
    kind: 'linked',
    runId,
    events: 1,
    newEvents: 1,
    journeys: 1,
    hasMoreCalls,
    ...writes,
    ...timings,
    ...phases,
  };
}

/** The linker would not take a stretch: try half of it. */
function shorter(maxCalls: number, phases = PHASES): LinkOutcome {
  return {
    kind: 'fall-back',
    next: { kind: 'whole', maxCalls },
    refusal: 'duplicate-span',
    detail: 'DuplicateSpanError: span s1 is on two events',
    ...phases,
  };
}

/**
 * A service answering each `link` with the next outcome, and what it was
 * asked; of the workspaces it is asked about, those in `stalled` have
 * stored no run since.
 */
function service(
  outcomes: LinkOutcome[],
  pages: WorkspaceScope[][] = [],
  stalled: readonly WorkspaceScope[] = [],
): JourneyLinkingService & {
  links: number;
  attempts: (LinkAttempt | undefined)[];
  asked: WorkspacePage[];
  checkedSince: Date[];
} {
  const asked: WorkspacePage[] = [];
  const attempts: (LinkAttempt | undefined)[] = [];
  const checkedSince: Date[] = [];
  const state = {
    links: 0,
    attempts,
    asked,
    checkedSince,
    link: (_scope: WorkspaceScope, attempt?: LinkAttempt) => {
      state.links += 1;
      attempts.push(attempt);
      const outcome = outcomes.shift();
      if (outcome === undefined)
        throw new Error('asked to link once too often');
      return Promise.resolve(outcome);
    },
    pendingWorkspaces: (page: WorkspacePage) => {
      asked.push(page);
      return Promise.resolve(pages.shift() ?? []);
    },
    workspacesStalledSince: (
      scopes: readonly WorkspaceScope[],
      since: Date,
    ) => {
      checkedSince.push(since);
      return Promise.resolve(
        scopes.filter((scope) =>
          stalled.some((each) => each.workspaceId === scope.workspaceId),
        ),
      );
    },
  };
  return state;
}

function linkRun(
  linking: JourneyLinkingService,
  steps: { id: string; handler: () => unknown }[] = [],
  client = inngest(),
) {
  return new InngestTestEngine({
    function: createJourneyLinkingFunction(client, linking, 1),
  }).execute({
    events: [
      {
        name: 'journey-linking/events.arrived',
        data: { schemaVersion: 1, ...SCOPE },
      },
    ],
    steps: [COLLECTED_ARRIVALS, ...steps],
  });
}

describe("the linking job's admission", () => {
  // Fails if someone lets one workspace link twice at once (each run would
  // replace the other's journeys), or holds every workspace to the one link
  // the monolith allowed whatever RAW_LINK_CAPACITY says.
  it('links each workspace alone, up to capacity across them', () => {
    const arrived = createJourneyLinkingFunction(inngest(), service([]), 4);
    const continued = createJourneyLinkingContinuationFunction(
      inngest(),
      service([]),
      4,
    );
    for (const fn of [arrived, continued])
      expect(fn.opts.concurrency).toEqual([
        {
          limit: 1,
          scope: 'env',
          key: '"journey-linking:workspace:" + event.data.workspaceId',
        },
        { limit: 4, scope: 'env', key: '"journey-linking:capacity"' },
      ]);
    expect(continued.opts.debounce).toBeUndefined();
  });

  // Fails if someone restores the sliding debounce, queues every arrival,
  // or applies arrival admission to continuations carrying a fallback.
  it('admits a bounded number of arrival wakes per workspace and lets continuations through', () => {
    const arrived = createJourneyLinkingFunction(inngest(), service([]), 4);
    const continued = createJourneyLinkingContinuationFunction(
      inngest(),
      service([]),
      4,
    );

    expect(arrived.opts.rateLimit).toEqual({
      limit: 1,
      period: '1m',
      key: 'event.data.workspaceId',
    });
    expect(arrived.opts.singleton).toEqual({
      key: 'event.data.workspaceId',
      mode: 'skip',
    });
    expect(arrived.opts.debounce).toBeUndefined();
    expect(arrived.opts.throttle).toBeUndefined();
    expect(continued.opts.rateLimit).toBeUndefined();
    expect(continued.opts.singleton).toBeUndefined();
  });

  // Fails if someone reads the ledger before the rate-limit window closes:
  // arrivals at the end of a burst could then wait for the sweep.
  it('collects the arrival window before reading the ledger', async () => {
    const actions = new Map<string, unknown>();
    const linking: JourneyLinkingService = {
      ...service([]),
      link: () => {
        actions.set('link', undefined);
        return Promise.resolve(linked('r1', false));
      },
    };
    const { result, error } = await new InngestTestEngine({
      function: createJourneyLinkingFunction(inngest(), linking, 1),
    }).execute({
      events: [
        {
          name: 'journey-linking/events.arrived',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
      transformCtx: (ctx) => ({
        ...ctx,
        step: {
          ...ctx.step,
          sleep: (_id, duration) => {
            actions.set('sleep', duration);
            return Promise.resolve();
          },
        },
      }),
    });

    expect(error).toBeUndefined();
    expect([...actions]).toEqual([
      ['sleep', '1m'],
      ['link', undefined],
    ]);
    expect(result).toEqual({ outcome: 'linked', runs: ['r1'] });
  });

  // Fails if someone ignores a custom arrivalWindow in createJourneyLinkingFunction
  // or createJourneyLinkingFunctions, lets rateLimit.period and collect-arrivals
  // sleep diverge, reintroduces debounce, or drops singleton skip.
  it('forwards a custom arrivalWindow through createJourneyLinkingFunction and createJourneyLinkingFunctions while keeping fixed-window admission', async () => {
    const recordSleep = async (
      fn: InngestFunction.Any,
      replayedSteps: { id: string; handler: () => unknown }[] = [],
    ) => {
      const sleeps = new Map<unknown, unknown>();
      const { error } = await new InngestTestEngine({
        function: fn,
      }).execute({
        events: [
          {
            name: 'journey-linking/events.arrived',
            data: { schemaVersion: 1, ...SCOPE },
          },
        ],
        steps: replayedSteps,
        transformCtx: (ctx) => ({
          ...ctx,
          step: {
            ...ctx.step,
            sleep: (id, duration) => {
              sleeps.set(id, duration);
              return Promise.resolve();
            },
          },
        }),
      });
      expect(error).toBeUndefined();
      return [...sleeps];
    };

    const direct = createJourneyLinkingFunction(
      inngest(),
      service([linked('r1', false)]),
      2,
      undefined,
      '20s',
    );
    expect(direct.opts.rateLimit).toEqual({
      key: 'event.data.workspaceId',
      limit: 1,
      period: '20s',
    });
    expect(direct.opts.debounce).toBeUndefined();
    expect(direct.opts.throttle).toBeUndefined();
    expect(direct.opts.singleton).toEqual({
      key: 'event.data.workspaceId',
      mode: 'skip',
    });
    expect(await recordSleep(direct)).toEqual([['collect-arrivals', '20s']]);

    const findById = (fns: InngestFunction.Like[], id: string) => {
      const found = fns.find(
        (fn) => (fn as unknown as InngestFunction.Any).opts.id === id,
      );
      if (found === undefined) throw new Error(`Missing function ${id}`);
      return found as unknown as InngestFunction.Any;
    };

    const { client, sent } = alertsClient();
    const deadline = new Date('2026-11-10T13:00:00Z');
    const nextDueAt = vi.fn(() => Promise.resolve(deadline));
    const customBundle = createJourneyLinkingFunctions({
      engine: {} as LinkingEngine,
      inngest: client,
      alertsDue: { nextDueAt },
      database: {} as DatabaseRuntime['db'],
      telemetry: createNoopTelemetry(),
      commitSha: undefined,
      capacity: 2,
      arrivalWindow: '20s',
      runLimits: undefined,
      now: undefined,
    });
    const bundledLink = findById(customBundle, 'journey-linking-link');
    const bundledContinue = findById(customBundle, 'journey-linking-continue');

    expect(bundledLink.opts.rateLimit).toEqual({
      key: 'event.data.workspaceId',
      limit: 1,
      period: '20s',
    });
    expect(bundledLink.opts.debounce).toBeUndefined();
    expect(bundledLink.opts.throttle).toBeUndefined();
    expect(bundledLink.opts.singleton).toEqual({
      key: 'event.data.workspaceId',
      mode: 'skip',
    });
    expect(
      await recordSleep(bundledLink, [
        { id: 'link-0', handler: () => linked('r1', false) },
      ]),
    ).toEqual([['collect-arrivals', '20s']]);
    expect(nextDueAt).toHaveBeenCalledWith(SCOPE);
    expect(sent).toMatchObject([duePassEventOf(SCOPE, deadline)]);
    expect(bundledContinue.opts.rateLimit).toBeUndefined();
    expect(bundledContinue.opts.singleton).toBeUndefined();
    expect(bundledContinue.opts.debounce).toBeUndefined();

    const defaultBundle = createJourneyLinkingFunctions({
      engine: {} as LinkingEngine,
      inngest: inngest(),
      database: {} as DatabaseRuntime['db'],
      telemetry: createNoopTelemetry(),
      commitSha: undefined,
      capacity: 2,
      runLimits: undefined,
      now: undefined,
    });
    const defaultBundledLink = findById(defaultBundle, 'journey-linking-link');
    expect(defaultBundledLink.opts.rateLimit).toEqual({
      key: 'event.data.workspaceId',
      limit: 1,
      period: '1m',
    });
    expect(
      await recordSleep(defaultBundledLink, [
        { id: 'link-0', handler: () => ({ kind: 'up-to-date' }) },
      ]),
    ).toEqual([['collect-arrivals', '1m']]);
  });
});

describe('the linking job, through Inngest', () => {
  // Fails if a replayed send gets a new event identity and starts a duplicate chain.
  it('keeps continuation identity across replayed sends without sharing it across runs', async () => {
    const sent: { id?: string }[] = [];
    const client = new Inngest({
      id: 'continuation-retry',
      eventKey: 'test',
      logger: pino({ enabled: false }),
      fetch: (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body !== 'string') throw new Error('Expected JSON');
        sent.push(...(JSON.parse(init.body) as { id?: string }[]));
        return Promise.resolve(Response.json({ ids: ['next'], status: 200 }));
      },
    });
    const run = (runId: string) =>
      new InngestTestEngine({
        function: createJourneyLinkingFunction(client, service([]), 1, {
          maxSteps: 1,
          maxWorkMs: 300_000,
        }),
        transformCtx: (ctx) => ({ ...mockCtx(ctx), runId }),
      }).execute({
        events: [
          {
            name: 'journey-linking/events.arrived',
            data: { schemaVersion: 1, ...SCOPE },
          },
        ],
        steps: [
          COLLECTED_ARRIVALS,
          { id: 'link-0', handler: () => ({ ...shorter(1), elapsedMs: 1 }) },
        ],
      });
    expect((await run('replayed-run')).error).toBeUndefined();
    expect((await run('replayed-run')).error).toBeUndefined();
    expect((await run('another-run')).error).toBeUndefined();
    expect(sent).toHaveLength(3);
    expect(sent[0]?.id).toEqual(expect.any(String));
    expect(sent[1]?.id).toBe(sent[0]?.id);
    expect(sent[2]?.id).not.toBe(sent[0]?.id);
  });

  // Fails if either budget is ignored, or a new run forgets the fallback
  // durably saved by a previous step before the process restarted.
  it.each([
    {
      maxSteps: 1,
      maxWorkMs: 300_000,
      elapsedMs: 10,
      saved: { kind: 'whole', maxCalls: 1 },
    },
    {
      maxSteps: 32,
      maxWorkMs: 300_000,
      elapsedMs: 300_001,
      saved: { kind: 'whole', maxCalls: 1 },
    },
    {
      maxSteps: 1,
      maxWorkMs: 300_000,
      elapsedMs: 10,
      saved: { kind: 'proofs-only', callId: SCOPE.workspaceId },
    },
    {
      maxSteps: 1,
      maxWorkMs: 300_000,
      elapsedMs: 10,
      saved: {
        kind: 'skip',
        callId: SCOPE.workspaceId,
        refusal: 'too-large',
        detail: 'worker heap limit reached',
      },
    },
  ])(
    'preserves the replayed fallback when its budget is exhausted: %j',
    async ({ elapsedMs, saved, ...budget }) => {
      const sent: { name: string; data: unknown }[] = [];
      const client = new Inngest({
        id: 'journey-linking-test',
        eventKey: 'test-event-key',
        logger: pino({ enabled: false }),
        fetch: (_url: string | URL | Request, init?: RequestInit) => {
          if (typeof init?.body !== 'string') throw new Error('Expected JSON');
          sent.push(
            ...(JSON.parse(init.body) as { name: string; data: unknown }[]),
          );
          return Promise.resolve(
            Response.json({ ids: ['continuation'], status: 200 }),
          );
        },
      });
      const linking = service([linked('r1', false)]);
      const first = await new InngestTestEngine({
        function: createJourneyLinkingFunction(client, linking, 1, budget),
      }).execute({
        events: [
          {
            name: 'journey-linking/events.arrived',
            data: { schemaVersion: 1, ...SCOPE },
          },
        ],
        steps: [
          COLLECTED_ARRIVALS,
          {
            id: 'link-0',
            handler: () => ({ ...shorter(1), next: saved, elapsedMs }),
          },
        ],
      });
      expect(first.error).toBeUndefined();
      expect(first.result).toEqual({ outcome: 'continued', runs: [] });
      expect(linking.links).toBe(0);
      const next = sent[0];
      if (next === undefined) throw new Error('Missing continuation');
      expect(next.data).toEqual({
        schemaVersion: 1,
        ...SCOPE,
        attempt: saved,
      });
      const resumed = await new InngestTestEngine({
        function: createJourneyLinkingContinuationFunction(
          client,
          linking,
          1,
          budget,
        ),
      }).execute({ events: [next] });
      expect(resumed.error).toBeUndefined();
      expect(resumed.result).toEqual({ outcome: 'linked', runs: ['r1'] });
      expect(linking.attempts).toEqual([saved]);
    },
  );

  // Fails if a backlog drains in one unbounded function, or if its next
  // attempt goes through arrival admission and can be skipped.
  it('drains an extended backlog across bounded durable continuations', async () => {
    const sent: { name: string; data: unknown }[] = [];
    const client = new Inngest({
      id: 'journey-linking-test',
      eventKey: 'test-event-key',
      logger: pino({ enabled: false }),
      fetch: (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body !== 'string') throw new Error('Expected JSON');
        const batch = JSON.parse(init.body) as {
          name: string;
          data: unknown;
        }[];
        sent.push(...batch);
        return Promise.resolve(
          Response.json({ ids: batch.map((_, i) => String(i)), status: 200 }),
        );
      },
    });
    const linking = service([
      linked('r1', true),
      linked('r2', true),
      shorter(1),
      linked('r3', true),
      linked('r4', false),
    ]);
    const budget = { maxSteps: 2, maxWorkMs: 300_000 };
    const first = await new InngestTestEngine({
      function: createJourneyLinkingFunction(client, linking, 1, budget),
    }).execute({
      steps: [COLLECTED_ARRIVALS],
      events: [
        {
          name: 'journey-linking/events.arrived',
          data: { schemaVersion: 1, ...SCOPE },
        },
      ],
    });
    expect(first.error).toBeUndefined();
    expect(first.result).toEqual({ outcome: 'continued', runs: ['r1', 'r2'] });
    expect(linking.links).toBe(2);
    const next = sent.shift();
    if (next === undefined) throw new Error('Missing continuation');
    expect(next.name).toBe('journey-linking/continuation.requested');
    expect(next.data).toEqual({ schemaVersion: 1, ...SCOPE, attempt: null });
    const continuation = createJourneyLinkingContinuationFunction(
      client,
      linking,
      1,
      budget,
    );
    const second = await new InngestTestEngine({
      function: continuation,
    }).execute({ events: [next] });
    expect(second.error).toBeUndefined();
    expect(second.result).toEqual({ outcome: 'continued', runs: ['r3'] });
    const last = sent.shift();
    if (last === undefined) throw new Error('Missing final continuation');
    const third = await new InngestTestEngine({
      function: continuation,
    }).execute({ events: [last] });
    expect(third.error).toBeUndefined();
    expect(third.result).toEqual({ outcome: 'linked', runs: ['r4'] });
    expect(linking.attempts).toEqual([
      undefined,
      undefined,
      undefined,
      { kind: 'whole', maxCalls: 1 },
      undefined,
    ]);
    expect(sent).toEqual([]);
  });

  // Fails if someone names every stretch's step alike: a retry after a
  // failure between stretches would replay the first answer for each and
  // never link the rest.
  it('after a failure between stretches, replays the stretch done and links the next', async () => {
    const linking = service([linked('r2', false)]);
    const { result } = await linkRun(linking, [
      { id: 'link-0', handler: () => linked('r1', true) },
    ]);

    expect(result).toEqual({ outcome: 'linked', runs: ['r1', 'r2'] });
    expect(linking.links).toBe(1);
  });

  // Fails if someone reads only `hasMoreCalls` from a replayed step: a run an
  // older deploy began, replaying its step saved with `callsLeft`, would stop
  // with calls left, and the backlog would wait for the sweep. Fails too if
  // someone reads such a step as leaving calls whatever it counted.
  it.each([
    { left: 'one call left', callsLeft: 1, runs: ['r1', 'r2'], links: 1 },
    { left: 'none left', callsLeft: 0, runs: ['r1'], links: 0 },
  ])(
    'after a deploy, replays a step saved with $left as it said',
    async ({ callsLeft, runs, links }) => {
      const linking = service([linked('r2', false)]);
      const { result, error } = await linkRun(linking, [
        {
          id: 'link-0',
          handler: () => ({
            kind: 'linked',
            runId: 'r1',
            events: 1,
            newEvents: 1,
            journeys: 1,
            callsLeft,
            elapsedMs: 1,
          }),
        },
      ]);

      expect(error).toBeUndefined();
      expect(result).toEqual({ outcome: 'linked', runs });
      expect(linking.links).toBe(links);
    },
  );

  // Fails if someone makes a refused answer final while the stretch holds
  // more than one call: one call the linker refuses would hold every call
  // behind it pending for good, however few of them it spoiled. Fails too if
  // someone keeps the short size past a stored run: a backlog would crawl
  // through one call a run after a single refusal.
  it('asks for each shorter stretch in a step of its own, and starts the next run from the normal size', async () => {
    const linking = service([
      shorter(2),
      shorter(1),
      linked('r1', true),
      linked('r2', false),
    ]);
    const { result, error } = await linkRun(linking);

    expect(error).toBeUndefined();
    expect(result).toEqual({ outcome: 'linked', runs: ['r1', 'r2'] });
    expect(linking.attempts).toEqual([
      undefined,
      { kind: 'whole', maxCalls: 2 },
      { kind: 'whole', maxCalls: 1 },
      undefined,
    ]);
  });

  // Fails if someone holds the short size outside the step's answer, in
  // process memory: a restart would forget it and repeat the failed link.
  it('after a restart between attempts, makes the attempt the replayed step named', async () => {
    const linking = service([linked('r1', false)]);
    await linkRun(linking, [{ id: 'link-0', handler: () => shorter(2) }]);

    expect(linking.attempts).toEqual([{ kind: 'whole', maxCalls: 2 }]);
  });

  // Fails if someone reads a named call being gone as nothing being left: a
  // step repeated after its commit would stop the job with calls pending.
  it('carries on when the call an attempt named is gone, from the normal size', async () => {
    const linking = service([
      {
        kind: 'fall-back',
        next: { kind: 'proofs-only', callId: 'c1' },
        refusal: 'too-large',
        detail: 'out of memory',
        ...PHASES,
      },
      { kind: 'call-gone' },
      linked('r1', false),
    ]);
    const { result } = await linkRun(linking);

    expect(result).toEqual({ outcome: 'linked', runs: ['r1'] });
    expect(linking.attempts).toEqual([
      undefined,
      { kind: 'proofs-only', callId: 'c1' },
      undefined,
    ]);
  });

  // Fails if someone drops a stored run's phase times, what it left, or how
  // many reopened journeys it left, deleted and inserted from the finished
  // line: CloudWatch could no longer split a slow run into its read and link
  // and its write under the run lock, or say how much of that write was
  // journeys rewritten. Fails too if someone drops where the reading and
  // linking went, a refused attempt's included: a slow run could no longer
  // be told to be ClickHouse's, PostgreSQL's or the worker's.
  it("logs a stored run's phase times, whether it left calls, and what it rewrote", async () => {
    const lines: unknown[] = [];
    const client = new Inngest({
      id: 'journey-linking-test',
      logger: pino(
        { base: null },
        {
          write: (line: string) => lines.push(JSON.parse(line)),
        },
      ),
    });
    const refusedPhases = {
      readNewEventsMs: 4_100,
      readReachableMs: 900,
      readMembersMs: 2_200,
      readSnapshotsMs: 650,
      linkWorkerMs: 300_000,
    };
    const storedPhases = {
      readNewEventsMs: 410,
      readReachableMs: 90,
      readMembersMs: 220,
      readSnapshotsMs: 65,
      linkWorkerMs: 380,
    };
    const linking = service([
      shorter(5_000, refusedPhases),
      linked(
        'r1',
        true,
        { readLinkMs: 1_234, writeTxMs: 567 },
        { unchangedJourneys: 40, deletedJourneys: 3, insertedJourneys: 5 },
        storedPhases,
      ),
      linked(
        'r2',
        false,
        { readLinkMs: 89, writeTxMs: 10 },
        { unchangedJourneys: 0, deletedJourneys: 2, insertedJourneys: 1 },
      ),
    ]);
    const { error } = await linkRun(linking, [], client);

    expect(error).toBeUndefined();
    expect(
      lines.filter(
        (line) =>
          (line as { msg?: unknown }).msg ===
          'journey linking attempt finished',
      ),
    ).toMatchObject([
      { outcome: 'fall-back', ...refusedPhases },
      {
        outcome: 'linked',
        hasMoreCalls: true,
        readLinkMs: 1_234,
        writeTxMs: 567,
        unchangedJourneys: 40,
        deletedJourneys: 3,
        insertedJourneys: 5,
        ...storedPhases,
      },
      {
        outcome: 'linked',
        hasMoreCalls: false,
        readLinkMs: 89,
        writeTxMs: 10,
        unchangedJourneys: 0,
        deletedJourneys: 2,
        insertedJourneys: 1,
      },
    ]);
  });

  // Fails if someone ends the job on a skipped call: the calls behind it
  // would wait for the sweep, one poison call at a time.
  it('carries on with the next calls after one is skipped', async () => {
    const linking = service([
      {
        kind: 'skipped',
        runId: 'r1',
        refusal: 'duplicate-span',
        hasMoreCalls: true,
        readLinkMs: 1,
        writeTxMs: 1,
      },
      linked('r2', false),
    ]);
    const { result, error } = await linkRun(linking);

    expect(error).toBeUndefined();
    expect(result).toEqual({ outcome: 'linked', runs: ['r1', 'r2'] });
  });
});

const A = { ...SCOPE, workspaceId: '019a0000-0000-7000-8000-0000000000c1' };
const B = { ...SCOPE, workspaceId: '019a0000-0000-7000-8000-0000000000c2' };
const C = { ...SCOPE, workspaceId: '019a0000-0000-7000-8000-0000000000c3' };

interface SentEvent {
  readonly id?: string;
  readonly name: string;
  readonly data: WorkspaceScope;
}

/**
 * The sweep run once, every page size 2, with what it sent as Inngest
 * received it: each send is a real step, sent through a client whose fetch
 * stands in for Inngest's event API. `sent` names each send's workspaces;
 * `events`, the events themselves.
 */
function sweepRun(
  linking: JourneyLinkingService,
  steps: { id: string; handler: () => unknown }[] = [],
) {
  const sent: string[][] = [];
  const events: SentEvent[][] = [];
  const checkIns: string[] = [];
  const client = new Inngest({
    id: 'journey-linking-test',
    eventKey: 'test-event-key',
    logger: pino({ enabled: false }),
    fetch: (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body !== 'string')
        throw new Error('the client sent a body that is not JSON text');
      const batch = JSON.parse(init.body) as SentEvent[];
      sent.push(batch.map((event) => event.data.workspaceId));
      events.push(batch);
      return Promise.resolve(
        Response.json({
          ids: batch.map((_, index) => String(index)),
          status: 200,
        }),
      );
    },
  });
  const run = new InngestTestEngine({
    function: createJourneyLinkingSweepFunction(
      client,
      linking,
      {
        startCheckIn: () => 'check-in',
        checkIn: (job) => checkIns.push(job.monitor),
      },
      2,
    ),
  }).execute({
    events: [{ name: 'inngest/scheduled.timer', data: {} }],
    steps,
  });
  return { run, sent, events, checkIns };
}

describe('the linking sweep, through Inngest', () => {
  // Fails if someone stops after the first page: workspaces past it would
  // never be asked for again.
  it('asks for every page of pending workspaces, each in its own step, then checks in', async () => {
    const linking = service([], [[A, B], [C]]);
    const { run, sent, checkIns } = sweepRun(linking);
    const { result, error } = await run;

    expect(error).toBeUndefined();
    expect(result).toEqual({ workspaces: 3, stalledWorkspaces: 0 });
    expect(sent).toEqual([[A.workspaceId, B.workspaceId], [C.workspaceId]]);
    expect(linking.asked).toEqual([
      { after: null, limit: 2 },
      { after: B.workspaceId, limit: 2 },
    ]);
    expect(checkIns).toEqual(['journey-linking-sweep']);
  });

  // Fails if someone pages from the start again on a retry: a failure
  // after the first page would ask for the same workspaces forever.
  it('after a failure between pages, replays the page read and reads the next after it', async () => {
    const linking = service([], [[C]]);
    const { run, sent } = sweepRun(linking, [
      { id: 'find-pending-workspaces-0', handler: () => [A, B] },
    ]);
    const { result } = await run;

    expect(result).toEqual({ workspaces: 3, stalledWorkspaces: 0 });
    expect(linking.asked).toEqual([{ after: B.workspaceId, limit: 2 }]);
    expect(sent).toEqual([[A.workspaceId, B.workspaceId], [C.workspaceId]]);
  });
});

describe('the linking sweep restarting a stalled workspace', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Fails if someone restarts a stalled workspace through the ordinary
  // arrival again (Agentrail's sat nine hours that way), restarts every
  // pending workspace (each restart starts a chain of its own), reads the
  // stall from another cutoff, or gives a restart an id the next sweep in
  // the same window does not repeat (one would join the queue each sweep).
  it('sends a continuation, once a window, to a pending workspace no run has stored for in two hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T09:30:00.000Z'));
    const linking = service([], [[A, B], [C]], [B, C]);
    const { run, events } = sweepRun(linking);
    const { result, error } = await run;

    expect(error).toBeUndefined();
    expect(result).toEqual({ workspaces: 3, stalledWorkspaces: 2 });
    expect(linking.checkedSince).toEqual([
      new Date('2026-11-28T07:30:00.000Z'),
      new Date('2026-11-28T07:30:00.000Z'),
    ]);
    // The window that began at 08:00 UTC, two hours long.
    const window = String(
      Math.floor(Date.parse('2026-11-28T08:00:00.000Z') / (2 * 60 * 60_000)),
    );
    const restart = (scope: WorkspaceScope) => ({
      id: `journey-linking-stalled-${scope.workspaceId}-${window}`,
      name: 'journey-linking/continuation.requested',
      data: { schemaVersion: 1, ...scope, attempt: null },
    });
    const arrival = (scope: WorkspaceScope) => ({
      name: 'journey-linking/events.arrived',
      data: { schemaVersion: 1, ...scope },
    });
    expect(events).toMatchObject([
      [arrival(A), arrival(B)],
      [restart(B)],
      [arrival(C)],
      [restart(C)],
    ]);
  });
});

describe('scheduling alerts after linking', () => {
  const due = new Date(123_456);
  async function run(
    outcome: LinkOutcome,
    deadline: Date | null,
    continuation = false,
  ) {
    const { client, sent } = alertsClient();
    const nextDueAt = vi.fn(() => Promise.resolve(deadline));
    const linking = service([outcome]);
    const job = continuation
      ? createJourneyLinkingContinuationFunction(
          client,
          linking,
          1,
          undefined,
          { nextDueAt },
        )
      : createJourneyLinkingFunction(client, linking, 1, undefined, undefined, {
          nextDueAt,
        });
    const { error } = await new InngestTestEngine({ function: job }).execute({
      events: [
        continuation
          ? {
              name: 'journey-linking/continuation.requested',
              data: { schemaVersion: 1, ...SCOPE, attempt: null },
            }
          : {
              name: 'journey-linking/events.arrived',
              data: { schemaVersion: 1, ...SCOPE },
            },
      ],
      steps: continuation ? [] : [COLLECTED_ARRIVALS],
    });
    expect(error).toBeUndefined();
    return { sent, nextDueAt };
  }

  // Fails if either trigger drops the due time after a commit.
  it.each([false, true])(
    'sends the exact due time after a commit (continuation=%s)',
    async (continuation) => {
      const { sent, nextDueAt } = await run(
        linked('r1', false),
        due,
        continuation,
      );
      expect(nextDueAt).toHaveBeenCalledWith(SCOPE);
      expect(sent).toMatchObject([duePassEventOf(SCOPE, due)]);
    },
  );

  // Fails if a redundant wake reads the alert backlog.
  it('skips the lookup without a committed run', async () => {
    const { sent, nextDueAt } = await run({ kind: 'up-to-date' }, due);
    expect(nextDueAt).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  // Fails if a missing deadline is turned into an immediate pass.
  it('sends nothing when no journey is due', async () => {
    const { sent, nextDueAt } = await run(linked('r1', false), null);
    expect(nextDueAt).toHaveBeenCalledWith(SCOPE);
    expect(sent).toEqual([]);
  });
});
