import type {
  SimulationAssignment,
  SimulationLeaseResponse,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  startClaimLoop,
  type ClaimLoopDependencies,
  type LoopObserver,
  type RunningAttempt,
} from '../src/claim/claim-loop.js';

/**
 * The loop that asks for work.
 *
 * Every collaborator is injected so the properties this file is responsible
 * for can be checked without Docker or a network: they are about ordering,
 * capacity and isolation, and none of them is about containers.
 *
 * The property that matters most is the last one. A per-run fault that
 * rejected the claim loop's work promise would exit the process -- one
 * malformed run would halt every concurrent run on the host. The high-level
 * design says it outright: fault isolation belongs in a test, not in a
 * convention.
 */

function assignment(id: string): SimulationAssignment {
  return {
    runId: `run-${id}`,
    executionId: `execution-${id}`,
    promptText: 'do the thing',
    image: 'argus/run-none@sha256:' + '0'.repeat(64),
    model: 'some-model',
    timeBudgetSeconds: 1800,
    credentialExpiresAt: '2036-01-01T00:00:00.000Z',
    environment: {},
    gateway: { host: 'gateway.test', port: 3002 },
    recordPrefix: `records/run-${id}/execution-${id}/`,
    livePrefix: `live/run-${id}/execution-${id}/`,
    leaseExpiresAt: '2026-09-21T10:01:00.000Z',
    proxy: {
      personaBaseUrl: 'http://gateway.test:3002/r/sk-argus-a-run-token',
      productHosts: [],
      rules: [],
      seedRequests: [],
      stateReads: [],
    },
    secretValues: [],
  };
}

/** Only runs are claimed here, so nothing about a preparation or a probe is ever asked. */
const NO_PREPARATIONS = {
  preparationResolved: () => Promise.reject(new Error('no preparation')),
  preparationHeartbeat: () => Promise.reject(new Error('no preparation')),
  preparationReport: () => Promise.reject(new Error('no preparation')),
  probeHeartbeat: () => Promise.reject(new Error('no probe')),
  probeReport: () => Promise.reject(new Error('no probe')),
  inspectionHeartbeat: () => Promise.reject(new Error('no inspection')),
  inspectionReport: () => Promise.reject(new Error('no inspection')),
  inspectionPersona: () => Promise.reject(new Error('no inspection')),
};

/** What one claim answers: runs, and no preparations. */
function runs(assignments: SimulationAssignment[]) {
  return { assignments, preparations: [], probes: [] };
}

function silent(): LoopObserver {
  return {
    event: () => undefined,
    problem: () => undefined,
    retrying: () => undefined,
  };
}

/** A settled attempt whose promise is already resolved. */
function done(): RunningAttempt {
  return { finished: Promise.resolve(), abandon: () => undefined };
}

interface Harness {
  readonly deps: ClaimLoopDependencies;
  readonly claims: Array<{ capacity: number }>;
  readonly heartbeats: Array<{ executionId: string; stage: string }>;
}

function harness(
  over: Partial<ClaimLoopDependencies> & {
    queue?: SimulationAssignment[][];
    lease?: SimulationLeaseResponse;
  } = {},
): Harness {
  const claims: Array<{ capacity: number }> = [];
  const heartbeats: Array<{ executionId: string; stage: string }> = [];
  const queue = over.queue ?? [];

  const deps: ClaimLoopDependencies = {
    runnerId: 'runner-a/boot-1',
    egressAddress: null,
    concurrency: 2,
    heartbeatMs: 60_000,
    idlePollMs: 1,
    control: {
      claim: (input) => {
        claims.push({ capacity: input.capacity });
        return Promise.resolve(runs(queue.shift() ?? []));
      },
      heartbeat: (input) => {
        heartbeats.push({
          executionId: input.executionId,
          stage: input.stage,
        });
        return Promise.resolve(
          over.lease ?? { kind: 'held', leaseExpiresAt: '' },
        );
      },
      report: () => Promise.resolve({ kind: 'recorded' }),
      ...NO_PREPARATIONS,
    },
    attempt: () => done(),
    prepare: () => done(),
    probe: () => done(),
    inspect: undefined,
    observe: silent(),
    wait: () => Promise.resolve(),
    ...over,
  };
  return { deps, claims, heartbeats };
}

/** Lets the microtask queue drain so fire-and-forget work settles. */
async function settle(times = 20): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

describe('asking for work', () => {
  it('claims again after the slot drains and exits on the empty answer', async () => {
    // Fails if someone treats a full slot as an empty answer.
    const attempt = Promise.withResolvers<void>();
    const { deps, claims } = harness({
      concurrency: 1,
      queue: [[assignment('a')]],
      attempt: () => ({ finished: attempt.promise, abandon: () => undefined }),
      wait: () => new Promise((resolve) => setTimeout(resolve, 1)),
    });

    const loop = startClaimLoop(deps, true);
    await settle();
    const whileRunning = [...claims];
    attempt.resolve();

    const timeout = setTimeout(() => loop.stopClaiming(), 20);
    await loop.stopped;
    clearTimeout(timeout);

    expect(whileRunning).toEqual([{ capacity: 1 }]);
    expect(claims).toEqual([{ capacity: 1 }, { capacity: 1 }]);
  });

  it('asks only for the room it has, and stops asking for more while full', async () => {
    const held: Array<() => void> = [];
    const { deps, claims } = harness({
      concurrency: 2,
      queue: [[assignment('a'), assignment('b')]],
      attempt: () => ({
        finished: new Promise<void>((resolve) => held.push(resolve)),
        abandon: () => undefined,
      }),
    });

    const loop = startClaimLoop(deps);
    await settle();
    const whileFull = [...claims];

    for (const release of held) release();
    await settle();
    const afterRelease = claims.length - whileFull.length;

    // Stopped before anything is asserted. A failed expectation throws out of
    // the test body, and a loop left running then spins on an instant `wait`
    // until the worker runs out of memory -- which reports as a crashed file
    // rather than as the assertion that failed.
    loop.stopClaiming();
    await loop.stopped;

    // Two running, so the next ask is for nothing at all -- and there is no
    // ask, because there is no room to put an answer.
    expect(whileFull).toEqual([{ capacity: 2 }]);
    // Room again, so it asks again.
    //
    // Counted rather than read off the end. `claims.at(-1)` was
    // `{ capacity: 2 }` whether this second ask happened or not, because the
    // FIRST one already is -- so a host that claimed once and never returned
    // its capacity passed, which is the one thing this exists to catch.
    expect(afterRelease).toBeGreaterThan(0);
    // And every ask is for what is actually free, never for more.
    expect(claims.every((one) => one.capacity === 2)).toBe(true);
  });

  it('says it can inspect when it has a browser, and starts what it is handed', async () => {
    const asked: boolean[] = [];
    const started: string[] = [];
    const inspection = {
      inspectionId: '0195a000-0000-7000-8000-0000000000c1',
      serverUrl: 'https://mcp.example.com/mcp',
      credential: { kind: 'none' as const },
      clients: [],
      clientMetadataUrl: null,
      pages: [],
      leaseExpiresAt: '2026-11-12T10:01:00.000Z',
    };
    const { deps } = harness({
      control: {
        ...NO_PREPARATIONS,
        heartbeat: () => Promise.resolve({ kind: 'held', leaseExpiresAt: '' }),
        report: () => Promise.resolve({ kind: 'recorded' }),
        claim: (input) => {
          asked.push(input.canInspect);
          return Promise.resolve({
            ...runs([]),
            ...(asked.length === 1 ? { inspections: [inspection] } : {}),
          });
        },
      },
      inspect: (handed) => {
        started.push(handed.inspectionId);
        return done();
      },
    });

    const loop = startClaimLoop(deps);
    await settle();
    loop.stopClaiming();
    await loop.stopped;

    expect(asked[0]).toBe(true);
    expect(started).toEqual([inspection.inspectionId]);
  });

  /**
   * An attempt is built to absorb its own faults and return an ending; one
   * that rejects anyway must not take the host with it.
   */
  it('keeps running when one attempt rejects outside its own error handling', async () => {
    const problems: string[] = [];
    const { deps, claims } = harness({
      concurrency: 2,
      queue: [[assignment('broken')], [assignment('fine')]],
      attempt: (given) => ({
        finished:
          given.runId === 'run-broken'
            ? Promise.reject(new Error('the attempt exploded'))
            : Promise.resolve(),
        abandon: () => undefined,
      }),
      observe: {
        event: () => undefined,
        problem: (problem) => problems.push(problem.message),
        retrying: () => undefined,
      },
    });

    const loop = startClaimLoop(deps);
    await settle();

    expect(problems).toContain(
      'an attempt failed outside its own error handling',
    );
    // Still asking: the loop survived, and the second run was taken.
    expect(claims.length).toBeGreaterThan(1);

    loop.stopClaiming();
    await expect(loop.stopped).resolves.toBeUndefined();
  });

  /**
   * A claim that throws is the control plane being unreachable, which is a
   * wait rather than a reason to stop. Spinning against it would turn an
   * outage into a denial of service we inflict on ourselves.
   */
  it('keeps asking after the control plane refuses, and waits in between', async () => {
    const waits: number[] = [];
    let asked = 0;
    const { deps } = harness({
      idlePollMs: 5_000,
      control: {
        claim: () => {
          asked += 1;
          return Promise.reject(new Error('connection refused'));
        },
        heartbeat: () => Promise.resolve({ kind: 'held', leaseExpiresAt: '' }),
        report: () => Promise.resolve({ kind: 'recorded' }),
        ...NO_PREPARATIONS,
      },
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });

    const loop = startClaimLoop(deps);
    await settle(50);
    loop.stopClaiming();
    await loop.stopped;

    expect(asked).toBeGreaterThan(1);
    // That it waited at all, before what it waited for. `[].every(...)` is
    // `true`, so with the wait removed entirely the line below passed on its
    // own and the backoff -- the thing that stops an unreachable control plane
    // becoming a self-inflicted hot loop -- was untested.
    expect(waits.length).toBeGreaterThan(0);
    expect(waits.every((ms) => ms === 5_000)).toBe(true);
  });
});

describe('saying this host is still working', () => {
  /**
   * An attempt shorter than one heartbeat interval would otherwise record no
   * stages at all, and a value known early -- which code the clone landed on
   * -- would wait up to a full interval before anything could know it.
   */
  it('beats immediately on every stage change, not only on the timer', async () => {
    const { deps, heartbeats } = harness({
      queue: [[assignment('a')]],
      heartbeatMs: 60_000,
      attempt: (_given, hooks) => {
        hooks.onStage('preparing', new Date('2026-09-21T10:00:04.000Z'));
        hooks.onStage('running', new Date('2026-09-21T10:00:31.000Z'));
        return done();
      },
    });

    const loop = startClaimLoop(deps);
    await settle();
    loop.stopClaiming();
    await loop.stopped;

    expect(heartbeats).toEqual([
      { executionId: 'execution-a', stage: 'preparing' },
      { executionId: 'execution-a', stage: 'running' },
    ]);
  });

  /**
   * The run belongs to another host now. Stopping the container is what keeps
   * two runners from spending a provider's money on one run, and what stops
   * this one storing a record nothing will ever point at.
   */
  it('abandons the attempt when the lease has moved on', async () => {
    const reasons: string[] = [];
    const { deps } = harness({
      queue: [[assignment('a')]],
      lease: { kind: 'lost' },
      attempt: (_given, hooks) => {
        hooks.onStage('running', new Date('2026-09-21T10:00:31.000Z'));
        return {
          finished: Promise.resolve(),
          abandon: (reason) => reasons.push(reason),
        };
      },
    });

    const loop = startClaimLoop(deps);
    await settle();
    loop.stopClaiming();
    await loop.stopped;

    // As lost, so nothing more of it is kept or sent: it is somebody else's.
    expect(reasons).toEqual(['lost']);
  });

  /**
   * An unreachable control plane is not a lost lease. Treating it as one would
   * throw away a run over a dropped packet; the next beat says the same thing,
   * and if nothing gets through the lease expires and the sweep decides.
   */
  it('does not abandon an attempt when a heartbeat cannot be delivered', async () => {
    let abandoned = 0;
    const { deps } = harness({
      queue: [[assignment('a')]],
      control: {
        claim: () => Promise.resolve(runs([assignment('a')])),
        heartbeat: () => Promise.reject(new Error('connection reset')),
        report: () => Promise.resolve({ kind: 'recorded' }),
        ...NO_PREPARATIONS,
      },
      attempt: (_given, hooks) => {
        hooks.onStage('running', new Date('2026-09-21T10:00:31.000Z'));
        return { finished: Promise.resolve(), abandon: () => (abandoned += 1) };
      },
    });

    const loop = startClaimLoop(deps);
    await settle();
    loop.stopClaiming();
    await loop.stopped;

    expect(abandoned).toBe(0);
  });
});

describe('stopping', () => {
  it('stops asking, lets in-flight runs finish, and can stop them outright', async () => {
    let released: (() => void) | undefined;
    const reasons: string[] = [];
    const { deps, claims } = harness({
      queue: [[assignment('a')]],
      attempt: () => ({
        finished: new Promise<void>((resolve) => {
          released = resolve;
        }),
        abandon: (reason) => {
          reasons.push(reason);
          released?.();
        },
      }),
    });

    const loop = startClaimLoop(deps);
    await settle();
    const askedWhileRunning = claims.length;

    loop.stopClaiming();
    await settle();
    // Nothing new is taken once it is stopping.
    expect(claims.length).toBe(askedWhileRunning);
    // NOTE: this assertion alone cannot fail while the harness answers a
    // claim synchronously -- the await never spans the abort. The test below
    // is the one that covers a claim already in flight.

    // The run is still going, so the loop has not finished draining.
    let drained = false;
    void loop.stopped.then(() => (drained = true));
    await settle();
    expect(drained).toBe(false);

    // The budget ran out: never leave a container running. As stopping, not
    // lost: the run is still this host's, so its record is kept and reported.
    loop.abandonAll();
    await loop.stopped;
    expect(reasons).toEqual(['stopping']);
  });
});

describe('stopping while the control plane is mid-answer', () => {
  /**
   * `stopClaiming` aborts a signal; it does not cancel a request already on
   * the wire, and that request may take as long as the control plane's
   * timeout allows. Work handed back after this host decided to stop must not
   * be started: each such run would have to wait out a whole lease expiry
   * before any other host could take it.
   *
   * The previous version of this file asserted the property with a harness
   * whose claim resolved synchronously, so the await never spanned the abort.
   * It was true of the test and false of the code.
   */
  it('does not start work returned by a claim that was already in flight', async () => {
    let answer: ((given: SimulationAssignment[]) => void) | undefined;
    let started = 0;
    const { deps } = harness({
      control: {
        claim: () =>
          new Promise((resolve) => {
            answer = (given) => {
              resolve(runs(given));
            };
          }),
        heartbeat: () => Promise.resolve({ kind: 'held', leaseExpiresAt: '' }),
        report: () => Promise.resolve({ kind: 'recorded' }),
        ...NO_PREPARATIONS,
      },
      attempt: () => {
        started += 1;
        return done();
      },
    });

    const loop = startClaimLoop(deps);
    await settle();

    // The claim is on the wire. SIGTERM lands now.
    loop.stopClaiming();
    // …and only then does the control plane answer, with real work.
    answer?.([assignment('late')]);
    await settle();
    await loop.stopped;

    expect(started).toBe(0);
  });

  /**
   * An attempt that rejects outside its own error handling is a defect, and
   * one defect must not cost the other runs their records. Draining has to
   * wait for the failures it has already absorbed, not re-raise them.
   */
  it('finishes draining the other runs when one rejects during the drain', async () => {
    let releaseGood: (() => void) | undefined;
    let failBad: ((error: Error) => void) | undefined;
    let goodFinished = false;
    const { deps } = harness({
      concurrency: 2,
      queue: [[assignment('good'), assignment('bad')]],
      attempt: (given) => ({
        finished:
          given.runId === 'run-good'
            ? new Promise<void>((resolve) => {
                releaseGood = () => {
                  goodFinished = true;
                  resolve();
                };
              })
            : new Promise<void>((_resolve, reject) => {
                failBad = reject;
              }),
        abandon: () => undefined,
      }),
    });

    const loop = startClaimLoop(deps);
    await settle();
    loop.stopClaiming();

    let drained = false;
    void loop.stopped.then(() => (drained = true));

    // One attempt blows up while the drain is already waiting.
    failBad?.(new Error('the attempt exploded'));
    await settle();
    // The drain is still waiting for the healthy run rather than rejecting.
    expect(drained).toBe(false);
    expect(goodFinished).toBe(false);

    releaseGood?.();
    await expect(loop.stopped).resolves.toBeUndefined();
    expect(goodFinished).toBe(true);
  });
});
