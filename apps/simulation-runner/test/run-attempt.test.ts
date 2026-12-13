import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  SimulationAssignment,
  SimulationReport,
  SimulationReportResponse,
} from '@agentrail/contracts';

import { ControlPlaneError } from '../src/claim/control-client.js';
import {
  runAttempt,
  type AttemptDependencies,
} from '../src/claim/run-attempt.js';
import type { RunDependencies } from '../src/execution/execute-run.js';
import { PART_OF_RECORD_LOST } from '../src/execution/record-parts.js';
import { COULD_NOT_START, STOPPED } from '../src/execution/run-outcome.js';
import { liveLogIn, memoryLiveStore } from './support/memory-live-store.js';

/**
 * One assignment, from claimed to reported.
 *
 * This file owns the two things `executeRun` deliberately does not: how an
 * ending reaches the control plane, and when a run's directory may be
 * deleted. Both decide whether evidence survives, and neither was covered
 * before.
 */

const REPORT_PATH = '/internal/simulations/report';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
  roots.length = 0;
});

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-run-attempt-'));
  roots.push(root);
  return root;
}

function sink(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

function assignment(): SimulationAssignment {
  return {
    runId: '0193f8c2-0000-4000-8000-000000000001',
    executionId: '0193f8c2-0000-4000-8000-0000000000e1',
    promptText: 'do the thing',
    image: `argus/run-none@sha256:${'0'.repeat(64)}`,
    model: 'some-model',
    timeBudgetSeconds: 1800,
    // Comfortably past the budget, so the pre-flight below is not what any
    // other case in this file is measuring.
    credentialExpiresAt: '2036-01-01T00:00:00.000Z',
    // The credential and the gateway's address. With the gateway in place
    // this map IS the container's model access, so a run started without it
    // has none -- and an agent launched into that is one that fails at its
    // own request and gets blamed for it.
    environment: {
      ANTHROPIC_API_KEY: 'sk-argus-a-run-token',
      ANTHROPIC_BASE_URL: 'http://gateway.test:3002/r/sk-argus-a-run-token',
    },
    gateway: { host: 'gateway.test', port: 3002 },
    recordPrefix: 'records/run/execution/',
    livePrefix: 'live/run/execution/',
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

interface Harness {
  readonly deps: AttemptDependencies;
  readonly reports: SimulationReport[];
  readonly stages: string[];
  /** What the container was actually started with. */
  readonly started: Array<Record<string, string>>;
}

function harness(
  runRoot: string,
  over: {
    report?: () => Promise<SimulationReportResponse>;
    removeLiveFiles?: (keys: readonly string[]) => Promise<void>;
    runDependencies?: Partial<Omit<RunDependencies, 'onStage' | 'abandoned'>>;
  } = {},
): Harness {
  const reports: SimulationReport[] = [];
  const stages: string[] = [];
  const started: Array<Record<string, string>> = [];

  // The network proxy as the real one behaves: it listens at once and ends
  // only when it is stopped.
  let endProxy = (): void => undefined;
  const dependencies: Omit<RunDependencies, 'onStage' | 'abandoned'> = {
    runRoot,
    container: {
      ensureImage: () => Promise.resolve({ kind: 'present' }),
      commitOverlay: () =>
        Promise.resolve({ kind: 'committed', commit: 'a'.repeat(40) }),
      createRunNetworks: (names) =>
        Promise.resolve({
          kind: 'created',
          networks: {
            run: {
              name: names.run,
              subnet: '10.77.0.0/24',
              gateway: '10.77.0.1',
            },
            outside: {
              name: names.outside,
              subnet: '10.78.0.0/24',
              gateway: '10.78.0.1',
            },
          },
        }),
      removeNetworks: () => Promise.resolve(),
      addressOn: () => Promise.resolve({ kind: 'found', address: '10.77.0.2' }),
      startBrowser: () => {
        throw new Error('no run in this file has a browser');
      },
      execInProxy: () =>
        Promise.resolve({ kind: 'exited', exitCode: 0, stderr: '' }),
      startProxy: () => ({
        events: Readable.from(['{"type":"started"}\n']),
        errors: Readable.from([]),
        errorTail: new PassThrough(),
        finished: new Promise<void>((resolve) => {
          endProxy = resolve;
        }),
        recentErrors: () => '',
        producedOutput: () => true,
        firstOutput: Promise.resolve(),
      }),
      start: (request) => {
        started.push({ ...request.environment });
        return {
          events: Readable.from(['{"type":"done"}\n']),
          errors: Readable.from([]),
          errorTail: new PassThrough(),
          finished: Promise.resolve(),
          recentErrors: () => '',
          producedOutput: () => true,
          firstOutput: Promise.resolve(),
        };
      },
      stop: (name) => {
        if (name.endsWith('-proxy')) endProxy();
        return Promise.resolve();
      },
      readExit: () =>
        Promise.resolve({ kind: 'exited', exitCode: 0, outOfMemory: false }),
      remove: () => Promise.resolve(),
      copyPreparedCode: () => Promise.resolve({ kind: 'copied' }),
      startProbe: () => {
        throw new Error('no probe');
      },
      createOutsideNetwork: () => {
        throw new Error('no inspection');
      },
      startInspectionBrowser: () => {
        throw new Error('no inspection');
      },
    },
    openRecord: () =>
      Promise.resolve({
        events: sink(),
        errors: sink(),
        network: sink(),
        setup: sink,
        stateRead: sink,
      }),
    readOverlay: () => Promise.resolve(),
    browserImage: undefined,
    readImageNotes: () =>
      Promise.resolve({
        notes: [],
        collectionProblems: [],
        agentReportedVersion: undefined,
        neverStarted: undefined,
        sessionCollected: true,
      }),
    archiveWorkspace: () =>
      Promise.resolve({ kind: 'archived', path: join(runRoot, 'w.tar') }),
    storeRecord: () => Promise.resolve({ artifacts: [], problems: [] }),
    openLiveLog: liveLogIn(memoryLiveStore()),
    stopGraceSeconds: 10,
    now: () => new Date('2026-09-21T10:00:00.000Z'),
    ...over.runDependencies,
  };

  return {
    reports,
    stages,
    started,
    deps: {
      runnerId: 'runner-a/boot-1',
      control: {
        claim: () =>
          Promise.resolve({ assignments: [], preparations: [], probes: [] }),
        heartbeat: () => Promise.resolve({ kind: 'held', leaseExpiresAt: '' }),
        report: (given) => {
          reports.push(given);
          return (
            over.report ??
            (() => Promise.resolve({ kind: 'recorded' as const }))
          )();
        },
        preparationResolved: () => Promise.reject(new Error('no preparation')),
        preparationHeartbeat: () => Promise.reject(new Error('no preparation')),
        preparationReport: () => Promise.reject(new Error('no preparation')),
        probeHeartbeat: () => Promise.reject(new Error('no probe')),
        probeReport: () => Promise.reject(new Error('no probe')),
        inspectionHeartbeat: () => Promise.reject(new Error('no inspection')),
        inspectionReport: () => Promise.reject(new Error('no inspection')),
        inspectionPersona: () => Promise.reject(new Error('no inspection')),
      },
      dependencies,
      observe: {
        event: () => undefined,
        problem: () => undefined,
        retrying: () => undefined,
      },
      removeLiveFiles: over.removeLiveFiles,
      reportBackoffMs: 0,
      wait: () => Promise.resolve(),
      now: () => new Date('2026-09-21T10:00:00.000Z'),
    },
  };
}

describe('running one assignment', () => {
  /**
   * Model access has an expiry now, and preparing a run is deliberately
   * unbounded and not charged to the agent's budget. A container started so
   * late that its credential dies inside the run produces an agent refused by
   * the gateway partway through, which exits non-zero and is recorded as
   * `agent_failed` -- a RESULT, so the run ends there and is never tried
   * again. the run rules forbid recording our own timing that way.
   */
  it('will not start a container whose credential dies inside the run', async () => {
    const runRoot = await newRoot();
    const { deps, reports, stages, started } = harness(runRoot);
    const problems: Array<{ fields: Record<string, unknown>; error: unknown }> =
      [];

    await runAttempt(
      {
        ...deps,
        observe: {
          ...deps.observe,
          problem: (fields, error) => problems.push({ fields, error }),
        },
      },
      {
        ...assignment(),
        timeBudgetSeconds: 1800,
        // Ten minutes, against a thirty-minute run.
        credentialExpiresAt: new Date(
          deps.now().getTime() + 600_000,
        ).toISOString(),
      },
      { onStage: (stage) => stages.push(stage) },
    ).finished;

    // No container, so no agent to blame.
    expect(started).toEqual([]);
    const [report] = reports;
    expect(report?.ending).toBe('could_not_start');
    // The customer reads a sentence; the timing that refused the run is
    // reported, with the run's ids.
    expect(report?.endingCause).toBe(COULD_NOT_START);
    expect(problems).toMatchObject([
      {
        fields: {
          runId: assignment().runId,
          executionId: assignment().executionId,
        },
        error: {
          name: 'RunStartError',
          message: expect.stringContaining('1800s') as string,
        },
      },
    ]);
    expect(report?.stages).toEqual([
      { stage: 'preparing', enteredAt: '2026-09-21T10:00:00.000Z' },
    ]);
    // The control plane hears the stage at once rather than at the next beat.
    expect(stages).toEqual(['preparing']);
  });

  /**
   * The directory is the only copy of the evidence until it is stored AND
   * something points at it. Deleting it after a record that went wrong, or
   * after an ending nobody accepted, loses the one thing left to look at.
   */
  const retention = [
    ['an accepted ending and a complete record', 'recorded', true, false],
    ['a record with a problem in it', 'recorded', false, true],
    ['an ending the control plane refused', 'lost', true, true],
  ] as const;

  it.each(retention)(
    'after %s the run directory is %s',
    async (_name, outcome, complete, kept) => {
      const runRoot = await newRoot();
      const { deps } = harness(runRoot, {
        report: () => Promise.resolve({ kind: outcome }),
        runDependencies: complete
          ? {}
          : {
              storeRecord: () =>
                Promise.resolve({
                  artifacts: [],
                  problems: ['storage refused the stream'],
                }),
            },
      });

      const given = assignment();
      await runAttempt(deps, given, { onStage: () => undefined }).finished;

      const directory = join(runRoot, given.executionId);
      const present = await stat(directory).then(
        () => true,
        () => false,
      );
      expect(present).toBe(kept);
    },
  );

  /**
   * The note is read by customers; which file the store refused, and why, is
   * reported with the run's ids instead, from the one place that has them.
   */
  it("reports what the record lost, and sends the customer's sentence", async () => {
    const runRoot = await newRoot();
    const problems: Array<{ fields: Record<string, unknown>; error: unknown }> =
      [];
    const { deps, reports } = harness(runRoot, {
      runDependencies: {
        storeRecord: () =>
          Promise.resolve({
            artifacts: [],
            problems: ['stream.jsonl: storage refused the stream'],
          }),
      },
    });

    await runAttempt(
      {
        ...deps,
        observe: {
          ...deps.observe,
          problem: (fields, error) => problems.push({ fields, error }),
        },
      },
      assignment(),
      { onStage: () => undefined },
    ).finished;

    expect(reports).toMatchObject([
      {
        parts: {
          stream: { state: 'incomplete', note: PART_OF_RECORD_LOST },
        },
      },
    ]);
    expect(problems).toMatchObject([
      {
        fields: {
          runId: assignment().runId,
          executionId: assignment().executionId,
        },
        error: {
          name: 'RunRecordError',
          message: expect.stringContaining(
            'storage refused the stream',
          ) as string,
        },
      },
    ]);
  });

  /**
   * Being unable to ask is asked again, for as long as the attempt is ours.
   * Giving up while the lease was still alive is what ran a finished agent a
   * second time: the attempt settled, its heartbeat stopped with it, the
   * lease lapsed, and the sweep put the run back in the queue.
   */
  /**
   * The live log is for following a run that is still going. Once its ending
   * is taken the run is read from its record, so the log goes -- and not a
   * moment before, while a reader may still be following it.
   */
  it.each([
    ['taken', 'recorded', 0],
    ['refused', 'lost', 1],
  ] as const)(
    'removes the live log once the ending is taken, and keeps it when it is %s',
    async (_name, answer, left) => {
      const runRoot = await newRoot();
      const store = memoryLiveStore();
      let liveWhenReporting = 0;
      const { deps } = harness(runRoot, {
        runDependencies: { openLiveLog: liveLogIn(store) },
        report: () => {
          liveWhenReporting = store.files.size;
          return Promise.resolve({ kind: answer });
        },
        removeLiveFiles: (keys) => {
          for (const key of keys) store.files.delete(key);
          return Promise.resolve();
        },
      });

      await runAttempt(deps, assignment(), { onStage: () => undefined })
        .finished;

      expect(liveWhenReporting).toBe(1);
      expect(store.files.size).toBe(answer === 'recorded' ? 0 : left);
    },
  );

  it('keeps trying an ending the control plane cannot take yet, until it is taken', async () => {
    const runRoot = await newRoot();
    let attempts = 0;
    const waits: number[] = [];
    const { deps } = harness(runRoot, {
      report: () => {
        attempts += 1;
        // Five failures: more than the four tries the runner used to stop at.
        return attempts <= 5
          ? Promise.reject(new ControlPlaneError(REPORT_PATH, 503, null))
          : Promise.resolve({ kind: 'recorded' as const });
      },
    });

    await runAttempt(
      {
        ...deps,
        reportBackoffMs: 2_000,
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      },
      assignment(),
      { onStage: () => undefined },
    ).finished;

    expect(attempts).toBe(6);
    // The wait grows with each try, and stops growing at three backoffs.
    expect(waits).toEqual([2_000, 4_000, 6_000, 6_000, 6_000]);
  });

  /**
   * A refusal is not asked again. `lost` means the run belongs to another
   * attempt and will never accept this one, and a 4xx is an answer about the
   * report itself, which the same report gets every time.
   */
  it.each([
    [
      'the run belongs to another attempt',
      () => Promise.resolve({ kind: 'lost' as const }),
    ],
    [
      'of a 4xx',
      () => Promise.reject(new ControlPlaneError(REPORT_PATH, 400, null)),
    ],
  ] as const)(
    'does not retry an ending refused because %s',
    async (_name, answer) => {
      const runRoot = await newRoot();
      let attempts = 0;
      const { deps } = harness(runRoot, {
        report: () => {
          attempts += 1;
          return answer();
        },
      });

      await runAttempt(deps, assignment(), { onStage: () => undefined })
        .finished;

      expect(attempts).toBe(1);
    },
  );

  /**
   * An attempt that is abandoned stops trying: when its lease has moved on a
   * report would be refused, and when this host has run out of shutdown
   * budget, trying on would keep it from ever stopping.
   */
  it.each(['lost', 'stopping'] as const)(
    'stops trying to deliver an ending once the attempt is abandoned: %s',
    async (reason) => {
      const runRoot = await newRoot();
      let attempts = 0;
      const attempt: { running?: ReturnType<typeof runAttempt> } = {};
      const { deps } = harness(runRoot, {
        report: () => {
          attempts += 1;
          // Abandoned while the control plane cannot answer.
          if (attempts === 2) attempt.running?.abandon(reason);
          // Taken in the end, so an attempt that ignored the abandonment is
          // counted rather than left trying for ever.
          return attempts < 10
            ? Promise.reject(new ControlPlaneError(REPORT_PATH, 503, null))
            : Promise.resolve({ kind: 'recorded' as const });
        },
      });

      attempt.running = runAttempt(deps, assignment(), {
        onStage: () => undefined,
      });
      await attempt.running.finished;

      expect(attempts).toBe(2);
    },
  );

  /**
   * The same retention rule, on the path that never reports.
   *
   * An attempt whose lease was lost sends nothing, so nothing will ever point
   * at what it stored. `executeRun` stops collecting the moment the lease
   * moves on, but the abort can land inside the upload itself -- and whatever
   * went out before it did is now under a prefix no row names. Deleting the
   * directory there destroys the only remaining copy of objects nobody can
   * find.
   *
   * When the abort arrives before anything was uploaded there is nothing to
   * reconcile, and keeping the directory would just fill the host.
   */
  const abandonedRetention = [
    ['nothing reached storage', false, false],
    ['the abort landed inside the upload', true, true],
  ] as const;

  it.each(abandonedRetention)(
    'after the lease is lost and %s the run directory is kept: %s',
    async (_name, storedSomething, kept) => {
      const runRoot = await newRoot();
      // A holder, because the store has to reach the attempt that is still
      // being constructed when the dependencies are built.
      const attempt: { running?: ReturnType<typeof runAttempt> } = {};

      const { deps } = harness(runRoot, {
        runDependencies: storedSomething
          ? {
              storeRecord: () => {
                // The lease moves on while objects are going out. One is
                // already written; the rest are stopped between files.
                attempt.running?.abandon('lost');
                return Promise.resolve({
                  artifacts: [
                    {
                      kind: 'stream' as const,
                      storageKey: 'records/run/execution/stream.jsonl',
                      byteCount: 12n,
                      sha256: 'a'.repeat(64),
                    },
                  ],
                  problems: [],
                });
              },
            }
          : {},
      });

      const given = assignment();
      attempt.running = runAttempt(deps, given, { onStage: () => undefined });
      // Before the container exists, so nothing is collected at all.
      if (!storedSomething) attempt.running.abandon('lost');
      await attempt.running.finished;

      const directory = join(runRoot, given.executionId);
      const present = await stat(directory).then(
        () => true,
        () => false,
      );
      expect(present).toBe(kept);
    },
  );

  /**
   * The runner is stopped, and its shutdown budget runs out while the agent
   * is working. Unlike a lost lease the attempt is still ours, and a report
   * would be accepted: the container is stopped with its grace period, which
   * is what lets the entrypoint copy the session out, what it recorded is
   * stored, and the run is reported `interrupted`, to be tried again. The
   * directory is the only other copy of that record, so it goes only once
   * the report has been accepted -- and not even then when Docker had to
   * kill the container before its session was copied out. A kill that lands
   * after the image marked the session copied, while it writes its patch,
   * cost the record nothing.
   */
  it.each([
    ['the report is accepted', false, 143, 'recorded', true, true],
    ['the report is refused', true, 143, 'lost', true, true],
    [
      'Docker killed the container before its session was copied out',
      true,
      137,
      'recorded',
      false,
      false,
    ],
    [
      'Docker killed the container after its session was copied out',
      false,
      137,
      'recorded',
      true,
      true,
    ],
  ] as const)(
    'stores and reports what a stopped runner recorded; when %s the run directory is kept: %s',
    async (_name, kept, exitCode, answer, sessionCollected, complete) => {
      const runRoot = await newRoot();
      const attempt: { running?: ReturnType<typeof runAttempt> } = {};
      const graces: number[] = [];
      let stored = 0;
      let release: () => void = () => undefined;
      const { deps, reports } = harness(runRoot, {
        report: () => Promise.resolve({ kind: answer }),
      });
      const { container } = deps.dependencies;

      const given = assignment();
      attempt.running = runAttempt(
        {
          ...deps,
          dependencies: {
            ...deps.dependencies,
            container: {
              ...container,
              start: (request) => {
                // The budget runs out while the agent is working.
                setImmediate(() => {
                  attempt.running?.abandon('stopping');
                });
                return {
                  ...container.start(request),
                  finished: new Promise<void>((resolve) => {
                    release = resolve;
                  }),
                };
              },
              stop: (name, graceSeconds) => {
                if (name.endsWith('-proxy')) {
                  return container.stop(name, graceSeconds);
                }
                graces.push(graceSeconds);
                release();
                return Promise.resolve();
              },
              // 143: the entrypoint honoured SIGTERM and finished. 137: the
              // grace period ran out first, before or after the image marked
              // the session copied out.
              readExit: (name) =>
                Promise.resolve({
                  kind: 'exited',
                  // The proxy, stopped after the agent, exits 0 as it does.
                  exitCode: name.endsWith('-proxy') ? 0 : exitCode,
                  outOfMemory: false,
                }),
            },
            readImageNotes: () =>
              Promise.resolve({
                notes: [],
                collectionProblems: [],
                agentReportedVersion: undefined,
                neverStarted: undefined,
                sessionCollected,
              }),
            storeRecord: () => {
              stored += 1;
              return Promise.resolve({
                artifacts: [
                  {
                    kind: 'stream' as const,
                    storageKey: 'records/run/execution/stream.jsonl',
                    byteCount: 12n,
                    sha256: 'a'.repeat(64),
                  },
                ],
                problems: [],
              });
            },
          },
        },
        given,
        { onStage: () => undefined },
      );
      await attempt.running.finished;

      expect(reports).toMatchObject([
        {
          ending: 'interrupted',
          endingCause: STOPPED.cause,
          artifacts: [{ kind: 'stream' }],
          parts: {
            session: { state: complete ? 'complete' : 'incomplete' },
          },
        },
      ]);
      expect(graces).toEqual([10]);
      expect(stored).toBe(1);
      const present = await stat(join(runRoot, given.executionId)).then(
        () => true,
        () => false,
      );
      expect(present).toBe(kept);
    },
  );

  /**
   * The shutdown budget runs out before the container starts -- during a
   * cold image pull, or the clone of a large repository. No agent is started
   * on a host that is going away, and the run is still reported rather than
   * left for the sweep, so it is tried again at once.
   */
  it('starts no container once the runner is stopping, and reports the run', async () => {
    const runRoot = await newRoot();
    const attempt: { running?: ReturnType<typeof runAttempt> } = {};
    const { deps, reports, started } = harness(runRoot);

    attempt.running = runAttempt(
      {
        ...deps,
        dependencies: {
          ...deps.dependencies,
          container: {
            ...deps.dependencies.container,
            ensureImage: () => {
              attempt.running?.abandon('stopping');
              return Promise.resolve({ kind: 'present' });
            },
          },
        },
      },
      assignment(),
      { onStage: () => undefined },
    );
    await attempt.running.finished;

    expect(started).toEqual([]);
    expect(reports).toMatchObject([
      { ending: 'interrupted', endingCause: STOPPED.cause },
    ]);
  });
});
