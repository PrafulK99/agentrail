import { existsSync, writeFileSync } from 'node:fs';
import { PassThrough, Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { composeRunner } from '../src/composition.js';
import { readRunnerConfig } from '../src/config.js';
import type { StartedContainer } from '../src/container/agent-container.js';
import {
  executeRun,
  type RunDependencies,
  type RunRequest,
} from '../src/execution/execute-run.js';
import type { RecordParts } from '@agentrail/contracts';

import {
  BROWSER_ENDED_EARLY,
  everyPart,
  PART_OF_RECORD_LOST,
  type PartsThatApply,
} from '../src/execution/record-parts.js';
import {
  BROWSER_DID_NOT_START,
  COULD_NOT_START,
  INTERRUPTED,
  OVERLAY_REFUSED,
  SEED_FAILED,
  STOPPED,
} from '../src/execution/run-outcome.js';
import { liveLogIn, memoryLiveStore } from './support/memory-live-store.js';

/**
 * The property the high-level design calls a requirement rather than a hope:
 * "Fault isolation belongs in a test, not in a convention." A single per-run
 * fault that escaped would reject the claim loop's promise and exit the
 * process, taking every concurrent run with it.
 *
 * Every collaborator here is injected precisely so this can be checked without
 * a container, and each of them can throw rather than reject in the real
 * world: a host out of file descriptors hands `spawn` a child with no streams,
 * and touching them throws synchronously.
 */
describe('executing a run', () => {
  const roots: string[] = [];
  afterEach(async () => {
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
    roots.length = 0;
  });

  const newRoot = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'argus-execute-run-'));
    roots.push(root);
    return root;
  };

  const request = (runRoot: string): RunRequest => ({
    runId: '0193f8c2-0000-4000-8000-000000000001',
    executionId: '0193f8c2-0000-4000-8000-0000000000e1',
    promptText: 'do the thing',
    image: 'argus/run-none:local',
    model: 'some-model',
    environment: {},
    gateway: { host: 'gateway.test', port: 3002 },
    repository: undefined,
    timeBudgetSeconds: 1800,
    recordPrefix: `records/${runRoot}/exec/`,
    livePrefix: 'live/run/exec/',
    overlayKey: undefined,
    mcpConfig: undefined,
    browserSetup: undefined,
    proxy: {
      personaBaseUrl: 'http://gateway.test:3002/r/token',
      productHosts: [],
      rules: [],
      seedRequests: [],
      stateReads: [],
    },
    secretValues: [],
  });

  const workingDependencies = (runRoot: string): RunDependencies => {
    const proxy = proxies();
    const browser = proxies();
    return {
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
        addressOn: (name) =>
          Promise.resolve({
            kind: 'found',
            address: isProxy(name) ? '10.77.0.2' : '10.77.0.3',
          }),
        startBrowser: browser.start,
        execInProxy: () =>
          Promise.resolve({ kind: 'exited', exitCode: 0, stderr: '' }),
        startProxy: proxy.start,
        start: () => ({
          events: Readable.from(['{"type":"done"}\n']),
          errors: Readable.from([]),
          errorTail: new PassThrough(),
          finished: Promise.resolve(),
          recentErrors: () => '',
          producedOutput: () => true,
          firstOutput: Promise.resolve(),
        }),
        stop: (name) => {
          if (isProxy(name)) proxy.stop();
          if (isBrowser(name)) browser.stop();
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
      browserImage: `argus/run-browser@sha256:${'d'.repeat(64)}`,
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
      now: () => new Date('2026-09-21T00:00:00.000Z'),
      onStage: () => undefined,
    };
  };

  /**
   * Every seam, and where its failure has to surface. The distinction is
   * A problem writing the record is never an agent failure and never
   * changes how the run ended, so it appears as an incomplete record instead.
   * A problem before or around the agent is what ended the run, so it decides
   * the ending.
   *
   * Either way the customer reads a sentence, and what broke is in the
   * failures the attempt reports: an `Error`'s own words -- Docker's, the
   * operating system's -- never reach the stored cause or note.
   */
  const seams = [
    ['ensureImage', 'cause'],
    ['start', 'cause'],
    ['readExit', 'cause'],
    ['remove', 'cause'],
    ['openRecord', 'cause'],
    ['readImageNotes', 'record'],
    ['archiveWorkspace', 'record'],
    ['storeRecord', 'record'],
  ] as const;

  it.each(seams)(
    'returns an outcome when %s throws',
    async (seam, surfaces) => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const explode = () => {
        throw new Error(`${seam} exploded`);
      };
      const broken: RunDependencies =
        seam === 'ensureImage' ||
        seam === 'start' ||
        seam === 'readExit' ||
        seam === 'remove'
          ? { ...deps, container: { ...deps.container, [seam]: explode } }
          : { ...deps, [seam]: explode };

      const result = await executeRun(broken, request(runRoot));

      // Whatever broke, a result came back rather than a rejection escaping to
      // take the process down with it.
      expect(result.outcome.ending).toBeTruthy();
      expect(
        result.failures.map((failure) => failure.message).join('\n'),
      ).toContain(`${seam} exploded`);
      if (surfaces === 'cause') {
        expect(result.outcome.cause).toBe(
          result.outcome.ending === 'could_not_start'
            ? COULD_NOT_START
            : INTERRUPTED,
        );
      } else {
        expect(result.outcome.ending).toBe('finished');
        expect(result.parts).toEqual(
          everyPart(PLAIN, { state: 'incomplete', note: PART_OF_RECORD_LOST }),
        );
      }
    },
  );

  /**
   * A container that emitted a byte existed. Only one that produced nothing at
   * all can honestly be called a run that never started.
   */
  it('separates a container we lost from one that never existed', async () => {
    const runRoot = await newRoot();
    const deps = workingDependencies(runRoot);
    const unknownExit = () =>
      Promise.resolve({ kind: 'unknown' as const, dockerError: 'daemon gone' });

    const lost = await executeRun(
      { ...deps, container: { ...deps.container, readExit: unknownExit } },
      request(runRoot),
    );
    expect(lost.outcome.ending).toBe('interrupted');

    const silent = await executeRun(
      {
        ...deps,
        container: {
          ...deps.container,
          readExit: unknownExit,
          start: () => ({
            ...deps.container.start({
              name: '',
              image: '',
              workspace: {
                root: '',
                input: '',
                code: '',
                home: '',
                output: '',
                ca: '',
                browser: '',
              },
              environment: {},
              network: '',
              dns: '',
            }),
            producedOutput: () => false,
          }),
        },
      },
      request(await newRoot()),
    );
    expect(silent.outcome.ending).toBe('could_not_start');
  });

  /**
   * The image says it never reached the agent.
   *
   * An image has work to do before it can start its agent -- Codex must write
   * a credential file, because it cannot authenticate from an environment
   * variable -- and that work can fail. When it does the container exits 1,
   * which is also what an agent that ran and failed exits with. The runner
   * cannot tell them apart, because telling them apart means knowing what a
   * given image does before it starts its agent.
   *
   * So the image says so in a file and this reads it blindly. The difference
   * is not cosmetic: `agent_failed` is a RESULT, so the run ends there and is
   * never tried again, and the record would state that the agent failed a run
   * it never executed. the run rules both forbid recording our own
   * step's failure as the agent's.
   *
   * Proven against a real container, not only here: a Codex image whose home
   * directory it cannot write exits 1 with this file present, and the same
   * image given a key the provider rejects does NOT write it -- that run's
   * agent really did run and really did fail, with the 401 in its stderr.
   */
  /**
   * The image diffs the agent's changes against this commit. It is written by
   * the runner, into the read-only input, because the agent can rewrite the
   * repository's own history.
   */
  it('tells the image which commit its code is at', async () => {
    const runRoot = await newRoot();
    const commit = 'b'.repeat(40);

    const result = await executeRun(workingDependencies(runRoot), {
      ...request(runRoot),
      repository: {
        preparedImage: `argus/prepared-repositories@sha256:${'c'.repeat(64)}`,
        commit,
      },
    });

    expect(result.outcome.ending).toBe('finished');
    expect(
      await readFile(
        join(runRoot, request(runRoot).executionId, 'input', 'base-commit'),
        'utf8',
      ),
    ).toBe(commit);
  });

  /**
   * The page follows a run from its live log until the run is read from its
   * record. What the agent printed last must be there by the time the record
   * is being stored, or the page goes blank for that whole upload.
   */
  it("has the agent's last line in its live log before the record is stored", async () => {
    const runRoot = await newRoot();
    const store = memoryLiveStore();
    let liveWhenStoring: string[] = [];

    const result = await executeRun(
      {
        ...workingDependencies(runRoot),
        openLiveLog: liveLogIn(store),
        storeRecord: () => {
          liveWhenStoring = [...store.files.values()];
          return Promise.resolve({ artifacts: [], problems: [] });
        },
      },
      request(runRoot),
    );

    expect(result.outcome.ending).toBe('finished');
    expect(liveWhenStoring).toHaveLength(1);
    expect(liveWhenStoring[0]).toContain('{"type":"done"}');
    expect(result.liveFiles).toEqual([...store.files.keys()]);
  });

  it('reports could_not_start when the image says the agent never ran', async () => {
    const runRoot = await newRoot();
    const deps = workingDependencies(runRoot);

    const result = await executeRun(
      {
        ...deps,
        readImageNotes: () =>
          Promise.resolve({
            notes: ['codex login failed'],
            collectionProblems: [],
            agentReportedVersion: undefined,
            neverStarted: 'codex login failed, so the agent was never started',
            sessionCollected: false,
          }),
        container: {
          ...deps.container,
          readExit: (name) =>
            Promise.resolve({
              kind: 'exited',
              // The proxy, stopped after the agent, exits 0 as it does.
              exitCode: isProxy(name) ? 0 : 1,
              outOfMemory: false,
            }),
        },
      },
      request(runRoot),
    );

    // Without the file this is `agent_failed`, and the run never runs again.
    expect(result.outcome).toEqual({
      ending: 'could_not_start',
      cause: COULD_NOT_START,
    });
    expect(result.failures).toMatchObject([
      {
        name: 'RunStartError',
        message:
          'launching the agent failed: codex login failed, so the agent was never started',
      },
    ]);
    // A run that never started an agent recorded everything there was.
    expect(incompleteParts(result.parts)).toEqual([]);
  });

  /**
   * An attempt that stops being ours.
   *
   * The control plane gave the run to another host, or this one is shutting
   * down. Either way the container has to stop and nothing may be stored: a
   * record under a prefix no row points at is unreadable through the API and
   * cannot be deleted with the run it belonged to.
   *
   * The abort is delivered at four different moments on purpose. An
   * `AbortSignal` fires its event once, at the instant it aborts -- a listener
   * added afterwards never fires at all -- so a sequence that only listens
   * silently misses every abort outside the window it was listening in, and
   * the container runs to its full time budget with nothing stopping it.
   */
  describe('abandoning an attempt', () => {
    const abandonmentPoints = [
      // Before the container is started at all: the abort landed during a cold
      // image pull or a clone of a large repository.
      ['before it starts', 'ensureImage'],
      // While the agent is working: the ordinary lost-lease case.
      ['while the agent works', 'start'],
      // After the streams close, while the exit is read and the record would
      // otherwise be collected and uploaded.
      ['while the record is collected', 'readExit'],
      // While the workspace is archived, before the first byte is uploaded.
      // Archiving a real repository's tree takes seconds to minutes -- 52 MB
      // of working tree in the measured case -- so a read taken before the
      // collection started cannot see an abort that lands inside it.
      ['while the workspace is archived', 'archiveWorkspace'],
    ] as const;

    it.each(abandonmentPoints)(
      'stops the container and stores nothing when abandoned %s',
      async (_when, seam) => {
        const runRoot = await newRoot();
        const deps = workingDependencies(runRoot);
        const abandoned = new AbortController();
        const stopped: string[] = [];
        let stored = 0;

        const abortAt =
          <T>(result: T) =>
          (): Promise<T> => {
            abandoned.abort();
            return Promise.resolve(result);
          };

        const result = await executeRun(
          {
            ...deps,
            abandoned: abandoned.signal,
            container: {
              ...deps.container,
              ...(seam === 'ensureImage'
                ? { ensureImage: abortAt({ kind: 'present' as const }) }
                : {}),
              ...(seam === 'readExit'
                ? {
                    readExit: abortAt({
                      kind: 'exited' as const,
                      exitCode: 0,
                      outOfMemory: false,
                    }),
                  }
                : {}),
              start: (request) => {
                if (seam === 'start') abandoned.abort();
                return deps.container.start(request);
              },
              stop: (name) => {
                if (isProxy(name)) return deps.container.stop(name, 0);
                stopped.push(name);
                return Promise.resolve();
              },
            },
            archiveWorkspace: (workspace) => {
              if (seam === 'archiveWorkspace') abandoned.abort();
              return deps.archiveWorkspace(workspace);
            },
            storeRecord: () => {
              stored += 1;
              return Promise.resolve({ artifacts: [], problems: [] });
            },
          },
          request(runRoot),
        );

        expect(result.outcome.ending).toBe('interrupted');
        expect(result.outcome.cause).toContain('abandoned');
        expect(stored).toBe(0);
        // A stop is sent only while a container is actually running. Before
        // `start` there is nothing to stop; by the time the exit is read the
        // streams have closed and the container has already gone, so a stop
        // there would be a command sent to something that no longer exists.
        // What abandonment still changes at that point is what is kept.
        expect(stopped).toEqual(seam === 'start' ? [result.containerName] : []);
      },
    );

    /**
     * The budget runs out, and THEN the lease moves on.
     *
     * Both facts are about the same container, and they used to share one
     * variable: the budget wrote "we stopped this" first, and the abandonment
     * that followed found it already written. Two decisions then read the
     * wrong answer -- the record was collected and uploaded for an attempt the
     * run had moved on from, and the ending claimed a time limit had been
     * measured when nothing of the attempt was kept. The runner then deleted
     * the only local copy of objects no row would ever point at.
     *
     * They are two questions with opposite tie-breaks. What stopped the
     * container: whichever came first, because that is what actually stopped
     * it. Whether anything may be stored: abandonment, at any moment, because
     * it is a later fact about who the attempt belongs to.
     */
    it('lets a lost lease outrank a budget that already fired', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const abandoned = new AbortController();
      const stopped: string[] = [];
      let stored = 0;

      // The container is held open past its budget and released once both
      // things have happened, in that order.
      let release: () => void = () => undefined;
      const finished = new Promise<void>((resolve) => {
        release = resolve;
      });

      const result = await executeRun(
        {
          ...deps,
          abandoned: abandoned.signal,
          container: {
            ...deps.container,
            start: (started) => ({
              ...deps.container.start(started),
              finished,
            }),
            stop: (name) => {
              if (isProxy(name)) return deps.container.stop(name, 0);
              stopped.push(name);
              // The first stop is the budget's. The lease moves on after it,
              // which is the ordering that used to be invisible.
              if (stopped.length === 1) {
                abandoned.abort();
                release();
              }
              return Promise.resolve();
            },
          },
          storeRecord: () => {
            stored += 1;
            return Promise.resolve({ artifacts: [], problems: [] });
          },
        },
        { ...request(runRoot), timeBudgetSeconds: 0.01 },
      );

      // Before the fix: `time_limit_reached`, and one store.
      expect(stored).toBe(0);
      expect(result.outcome.ending).toBe('interrupted');
      expect(result.outcome.cause).toContain('abandoned');
      expect(result.artifacts).toEqual([]);
    });
  });

  /**
   * The run's network proxy, which the agent's container joins. It is ours,
   * like the runner, so whatever happens to it is never the agent's failure,
   * and a network record it could not finish is never called complete.
   */
  describe('the network proxy', () => {
    /** A proxy that says nothing until `listen`, and ends at `end`. */
    function controlledProxy(): {
      started: StartedContainer;
      listen: () => void;
      end: () => void;
    } {
      let listen = (): void => undefined;
      let end = (): void => undefined;
      return {
        started: {
          events: Readable.from([]),
          errors: Readable.from([]),
          errorTail: new PassThrough(),
          finished: new Promise<void>((resolve) => {
            end = resolve;
          }),
          recentErrors: () => 'iptables: Permission denied',
          producedOutput: () => false,
          firstOutput: new Promise<void>((resolve) => {
            listen = resolve;
          }),
        },
        listen: () => {
          listen();
        },
        end: () => {
          end();
        },
      };
    }

    it('starts the agent only once the proxy is listening', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const proxy = controlledProxy();
      const order: string[] = [];

      const running = executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            startProxy: () => {
              order.push('proxy started');
              setImmediate(() => {
                order.push('proxy listening');
                proxy.listen();
              });
              return proxy.started;
            },
            start: (started) => {
              order.push('agent started');
              return deps.container.start(started);
            },
            stop: (name) => {
              if (isProxy(name)) proxy.end();
              return Promise.resolve();
            },
          },
        },
        request(runRoot),
      );

      const result = await running;
      expect(result.outcome.ending).toBe('finished');
      expect(order).toEqual([
        'proxy started',
        'proxy listening',
        'agent started',
      ]);
    });

    it("ends the attempt could_not_start, in the proxy's words, when it ends before listening", async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const proxy = controlledProxy();
      let agentStarted = false;

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            startProxy: () => {
              setImmediate(proxy.end);
              return proxy.started;
            },
            start: (started) => {
              agentStarted = true;
              return deps.container.start(started);
            },
            readExit: () =>
              Promise.resolve({
                kind: 'exited',
                exitCode: 1,
                outOfMemory: false,
              }),
          },
        },
        request(runRoot),
      );

      expect(agentStarted).toBe(false);
      expect(result.outcome).toEqual({
        ending: 'could_not_start',
        cause: COULD_NOT_START,
      });
      expect(result.failures).toMatchObject([
        {
          name: 'RunStartError',
          message:
            'starting the network proxy failed: iptables: Permission denied',
        },
      ]);
    });

    // Fails if someone marks the whole record lost when only the proxy
    // ended, or lets the agent run on without its network record.
    it('stops the agent and ends the attempt interrupted when the proxy ends under it', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const proxy = controlledProxy();
      const stopped: string[] = [];
      let release = (): void => undefined;

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            startProxy: () => {
              proxy.listen();
              return proxy.started;
            },
            start: (started) => {
              // The proxy dies while the agent is still working.
              setImmediate(proxy.end);
              return {
                ...deps.container.start(started),
                finished: new Promise<void>((resolve) => {
                  release = resolve;
                }),
              };
            },
            stop: (name) => {
              stopped.push(name);
              if (!isProxy(name)) release();
              return Promise.resolve();
            },
            readExit: (name) =>
              Promise.resolve({
                kind: 'exited',
                exitCode: isProxy(name) ? 1 : 143,
                outOfMemory: false,
              }),
          },
        },
        request(runRoot),
      );

      expect(stopped).toEqual([result.containerName]);
      expect(result.outcome).toEqual({
        ending: 'interrupted',
        cause: INTERRUPTED,
      });
      // Only the network part is short: the agent's own record is whole.
      expect(result.parts).toEqual({
        ...everyPart(PLAIN, { state: 'complete' }),
        network: { state: 'incomplete', note: PART_OF_RECORD_LOST },
      });
      expect(result.failures).toMatchObject([
        {
          name: 'RunInterruptedError',
          message:
            'keeping the network proxy running failed: iptables: Permission denied',
        },
        {
          name: 'RunRecordError',
          message:
            "collecting the run's record failed: the network recording stopped at 2026-09-21T00:00:00.000Z, before the agent did: iptables: Permission denied",
        },
      ]);
    });

    it('stops a proxy again when a stop sent while it was being created found nothing', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const proxy = controlledProxy();
      const abandoned = new AbortController();
      const stops: string[] = [];

      const result = await executeRun(
        {
          ...deps,
          abandoned: abandoned.signal,
          container: {
            ...deps.container,
            startProxy: () => {
              // The lease moves on while Docker is still creating the proxy.
              setImmediate(() => {
                abandoned.abort();
              });
              return proxy.started;
            },
            stop: (name) => {
              stops.push(name);
              if (stops.length === 1) {
                // Nothing to stop yet: the container comes up afterwards.
                setImmediate(proxy.listen);
              } else {
                proxy.end();
              }
              return Promise.resolve();
            },
          },
        },
        request(runRoot),
      );

      expect(result.outcome.cause).toContain('abandoned');
      expect(stops).toHaveLength(2);
    });

    it('stops and removes a listening proxy when starting the agent throws', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const handled: string[] = [];

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            start: () => {
              throw new Error('spawn EMFILE');
            },
            stop: (name, grace) => {
              handled.push(`stop ${name}`);
              return deps.container.stop(name, grace);
            },
            remove: (name) => {
              handled.push(`remove ${name}`);
              return Promise.resolve();
            },
          },
        },
        request(runRoot),
      );

      expect(result.outcome).toEqual({
        ending: 'interrupted',
        cause: INTERRUPTED,
      });
      expect(result.failures[0]?.message).toContain('spawn EMFILE');
      expect(handled.filter((line) => line.endsWith('-proxy'))).toEqual([
        `stop ${result.containerName}-proxy`,
        `remove ${result.containerName}-proxy`,
      ]);
    });

    // Fails if someone leaves the agent's container off what a throw cleans
    // up: it stays on the run network, Docker refuses to remove the network,
    // and its subnet is held until the next restart's sweep.
    it('stops the agent before the proxy and the networks when the sequence throws after its start', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const handled: string[] = [];

      const result = await executeRun(
        {
          ...deps,
          openLiveLog: () => {
            throw new Error('open EMFILE');
          },
          container: {
            ...deps.container,
            stop: (name, grace) => {
              handled.push(`stop ${name}`);
              return deps.container.stop(name, grace);
            },
            removeNetworks: (names) => {
              handled.push(`remove networks ${names.join(' ')}`);
              return deps.container.removeNetworks(names);
            },
          },
        },
        request(runRoot),
      );

      expect(result.failures[0]?.message).toContain('open EMFILE');
      const name = result.containerName;
      const agentStopped = handled.indexOf(`stop ${name}`);
      const proxyStopped = handled.indexOf(`stop ${name}-proxy`);
      const networksRemoved = handled.indexOf(
        `remove networks ${name}-network ${name}-outside`,
      );
      expect(agentStopped).toBeGreaterThanOrEqual(0);
      expect(agentStopped).toBeLessThan(proxyStopped);
      expect(proxyStopped).toBeLessThan(networksRemoved);
    });

    it('calls the record incomplete when the proxy is killed before writing what was still open', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            readExit: (name) =>
              Promise.resolve({
                kind: 'exited',
                exitCode: isProxy(name) ? 137 : 0,
                outOfMemory: false,
              }),
          },
        },
        request(runRoot),
      );

      expect(result.outcome.ending).toBe('finished');
      expect(incompleteParts(result.parts)).toEqual([
        [
          'network',
          'The network proxy was killed at the end of its stop grace period, so the connections still open then are not recorded.',
        ],
      ]);
      expect(result.failures).toEqual([]);
    });
  });

  /**
   * The steps around the agent that the run's assignment asks for (runtime
   * LLD 4.1): the overlay, the browser, `argus-setup prepare` before it, and
   * `argus-setup state-read` after it. Each is ours, so its failure is never
   * the agent's.
   */
  describe('the steps around the agent', () => {
    const SEEDED = {
      personaBaseUrl: 'http://gateway.test:3002/r/token',
      productHosts: [],
      rules: [],
      seedRequests: [
        {
          method: 'POST',
          url: 'https://api.ledgerline.test/v1/recipients',
          headers: { authorization: 'Bearer sk_test_Qm4v' },
          body: '{"name":"Test Contractor"}',
        },
      ],
      stateReads: [
        {
          key: 'r1a',
          method: 'GET',
          url: 'https://api.ledgerline.test/v1/payouts?limit=20',
          headers: { authorization: 'Bearer sk_test_Qm4v' },
        },
      ],
    };

    // Fails if someone starts the agent after `argus-setup prepare` exited 3,
    // reports a failed seed in any words but its own sentence, or returns
    // without storing what setup, the network and the browser recorded.
    it('never starts the agent after a seed failed, says so in its sentence, and stores the setup record', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      let agentStarted = false;
      const removed: string[][] = [];
      const storedWith: { agentRan: boolean }[] = [];
      const setupFile = {
        kind: 'setup',
        storageKey: 'records/run/execution/setup.jsonl',
        byteCount: 120n,
        sha256: 'a'.repeat(64),
      } as const;

      const result = await executeRun(
        {
          ...deps,
          storeRecord: (stored) => {
            storedWith.push({ agentRan: stored.agentRan });
            return Promise.resolve({ artifacts: [setupFile], problems: [] });
          },
          container: {
            ...deps.container,
            execInProxy: () =>
              Promise.resolve({
                kind: 'exited',
                exitCode: 3,
                stderr: '',
              }),
            start: (started) => {
              agentStarted = true;
              return deps.container.start(started);
            },
            removeNetworks: (names) => {
              removed.push([...names]);
              return Promise.resolve();
            },
          },
        },
        { ...request(runRoot), proxy: SEEDED, browserSetup: 'playwright_mcp' },
      );

      expect(agentStarted).toBe(false);
      expect(result.outcome).toEqual({
        ending: 'could_not_start',
        cause: SEED_FAILED,
      });
      expect(result.failures).toMatchObject([
        { name: 'SeedRequestFailedError' },
      ]);
      // The proxy is stopped and both networks go, as after any run.
      expect(removed).toEqual([
        [`${result.containerName}-network`, `${result.containerName}-outside`],
      ]);
      expect(storedWith).toEqual([{ agentRan: false }]);
      expect(result.artifacts).toEqual([setupFile]);
      expect(result.parts).toMatchObject({
        setup: { state: 'complete' },
        network: { state: 'complete' },
        browser: { state: 'complete' },
        stream: { state: 'complete' },
      });
    });

    // Fails if someone drops, after a failed seed, how the proxy ended: a
    // network record whose writing ended the proxy must not read complete.
    // Fails too if the proxy's ending marks the browser or setup lost: their
    // files were stored whole.
    it('marks only the network part lost when the proxy ended badly after a failed seed', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            execInProxy: () =>
              Promise.resolve({ kind: 'exited', exitCode: 3, stderr: '' }),
            readExit: (name) =>
              Promise.resolve({
                kind: 'exited',
                exitCode: name.endsWith('-proxy') ? 1 : 0,
                outOfMemory: false,
              }),
          },
        },
        { ...request(runRoot), proxy: SEEDED, browserSetup: 'playwright_mcp' },
      );

      expect(result.parts).toMatchObject({
        network: { state: 'incomplete' },
        setup: { state: 'complete' },
        browser: { state: 'complete' },
      });
      expect(result.failures).toMatchObject([
        { name: 'SeedRequestFailedError' },
        { name: 'RunRecordError' },
      ]);
    });

    // Fails if someone lets a seed whose answer never ends hold the attempt
    // through a runner stop: the proxy, the networks and the slot stay taken
    // until the shutdown budget runs out.
    it('ends a setup that never answers when the runner stops, by stopping the proxy', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const stopping = new AbortController();
      let endExec = (): void => undefined;
      const stopped: string[] = [];

      const result = await executeRun(
        {
          ...deps,
          stopping: stopping.signal,
          container: {
            ...deps.container,
            execInProxy: () =>
              new Promise((done) => {
                endExec = () => {
                  done({ kind: 'exited', exitCode: 137, stderr: '' });
                };
                stopping.abort();
              }),
            stop: (name, grace) => {
              stopped.push(name);
              if (isProxy(name)) endExec();
              return deps.container.stop(name, grace);
            },
          },
        },
        { ...request(runRoot), proxy: SEEDED },
      );

      expect(stopped[0]).toBe(`${result.containerName}-proxy`);
      expect(result.outcome).toEqual(STOPPED);
      expect(result.failures).toEqual([]);
    });

    // Fails if someone runs the state reads while the agent's container still
    // exists, or stamps the time they start before the agent has gone: an
    // agent request could then begin after it and be called setup traffic.
    it('reads the state only once the agent has gone', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const order: string[] = [];

      await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            execInProxy: (exec) => {
              order.push(exec.argv.join(' '));
              return Promise.resolve({
                kind: 'exited',
                exitCode: 0,
                stderr: '',
              });
            },
            start: (started) => {
              order.push('agent started');
              return deps.container.start(started);
            },
            remove: (name) => {
              if (!isProxy(name) && !isBrowser(name))
                order.push('agent removed');
              return Promise.resolve();
            },
          },
        },
        { ...request(runRoot), proxy: SEEDED },
      );

      expect(order).toEqual([
        'argus-setup prepare',
        'agent started',
        'agent removed',
        'argus-setup state-read',
      ]);
    });

    // Fails if someone stops handing `prepare` the browser's endpoint (the
    // sign-in cannot reach the browser), or sends the browser or the gateway
    // through mitmproxy (the persona call would be recorded, token and all).
    it("hands the setup the browser's endpoint, and reaches the browser and the gateway directly", async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const execs: { argv: readonly string[]; direct: readonly string[] }[] =
        [];

      await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            execInProxy: (exec) => {
              execs.push({ argv: exec.argv, direct: exec.direct });
              return Promise.resolve({
                kind: 'exited',
                exitCode: 0,
                stderr: '',
              });
            },
          },
        },
        { ...request(runRoot), proxy: SEEDED, browserSetup: 'playwright_mcp' },
      );

      expect(execs).toEqual([
        {
          argv: ['argus-setup', 'prepare', 'http://10.77.0.3:9222'],
          direct: ['gateway.test', '10.77.0.3'],
        },
        {
          argv: ['argus-setup', 'state-read'],
          direct: ['gateway.test', '10.77.0.3'],
        },
      ]);
    });

    // Fails if someone lets a failed state read mark the whole record lost,
    // or calls the state-read part complete when nothing was written.
    // Fails if someone stops reading browser/recording-errors.log: a run
    // whose screenshots could not all be taken would call its browser part
    // complete with images missing.
    it('marks the browser part when the recorder could not take a screenshot', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);

      const result = await executeRun(
        {
          ...deps,
          browserImage: `argus/run-browser@sha256:${'d'.repeat(64)}`,
          container: {
            ...deps.container,
            startBrowser: (started) => {
              writeFileSync(
                join(started.browserDir, 'recording-errors.log'),
                'screenshot 3: ffmpeg exited 1\n',
              );
              return deps.container.startBrowser(started);
            },
          },
        },
        { ...request(runRoot), browserSetup: 'playwright_mcp' },
      );

      expect(incompleteParts(result.parts)).toEqual([
        [
          'browser',
          "Some of the browser's screenshots could not be taken, so they are not here.",
        ],
      ]);
    });

    it('marks only the state read when it fails', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            execInProxy: (exec) =>
              Promise.resolve({
                kind: 'exited',
                exitCode: exec.argv.includes('state-read') ? 1 : 0,
                stderr: 'TypeError: fetch failed',
              }),
          },
        },
        { ...request(runRoot), proxy: SEEDED },
      );

      expect(result.outcome.ending).toBe('finished');
      expect(incompleteParts(result.parts)).toEqual([
        [
          'state_read',
          "The product's state after the run could not be read, so it is not here.",
        ],
      ]);
    });

    // Fails if someone writes the prepared image's commit as the base after
    // an overlay was committed on top of it: the diff would then hold the
    // overlay as if the agent had written it.
    it("diffs against the overlay's commit, not the prepared image's", async () => {
      const runRoot = await newRoot();
      const read: string[] = [];

      const result = await executeRun(
        {
          ...workingDependencies(runRoot),
          readOverlay: (key) => {
            read.push(key);
            return Promise.resolve();
          },
        },
        {
          ...request(runRoot),
          repository: {
            preparedImage: `argus/prepared-repositories@sha256:${'c'.repeat(64)}`,
            commit: 'b'.repeat(40),
          },
          overlayKey: 'overlays/wf_create_payout/3.tar',
        },
      );

      expect(read).toEqual(['overlays/wf_create_payout/3.tar']);
      expect(
        await readFile(
          join(runRoot, request(runRoot).executionId, 'input', 'base-commit'),
          'utf8',
        ),
      ).toBe('a'.repeat(40));
      // The report still names the commit the prepared image holds.
      expect(result.repositoryCommit).toBe('b'.repeat(40));
    });

    // Fails if someone treats a refused overlay as our own failure (the
    // customer would read "a problem on our side" for their workflow's
    // files), or starts the agent anyway.
    it("ends the run in the overlay's own words when its files are refused", async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      let agentStarted = false;

      const result = await executeRun(
        {
          ...deps,
          readOverlay: () => Promise.resolve(),
          container: {
            ...deps.container,
            commitOverlay: () =>
              Promise.resolve({
                kind: 'refused',
                members: './config -> /output: a link',
              }),
            start: (started) => {
              agentStarted = true;
              return deps.container.start(started);
            },
          },
        },
        { ...request(runRoot), overlayKey: 'overlays/wf_send_email/2.tar' },
      );

      expect(agentStarted).toBe(false);
      expect(result.outcome).toEqual({
        ending: 'could_not_start',
        cause: OVERLAY_REFUSED,
      });
      expect(result.failures.map(({ name }) => name)).toEqual([
        'OverlayRefusedError',
      ]);
    });

    // Fails if someone starts the agent when the browser ended before its
    // CDP endpoint was up, or ends that run in any words but the browser's.
    it('never starts the agent when the browser does not come up', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      let agentStarted = false;

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            startBrowser: () => ({
              events: Readable.from([]),
              errors: Readable.from(['Xvfb failed to start\n']),
              errorTail: new PassThrough(),
              finished: Promise.resolve(),
              recentErrors: () => 'Xvfb failed to start',
              producedOutput: () => false,
              firstOutput: new Promise<void>(() => undefined),
            }),
            start: (started) => {
              agentStarted = true;
              return deps.container.start(started);
            },
          },
        },
        { ...request(runRoot), browserSetup: 'playwright_mcp' },
      );

      expect(agentStarted).toBe(false);
      expect(result.outcome).toEqual({
        ending: 'could_not_start',
        cause: BROWSER_DID_NOT_START,
      });
      expect(result.failures).toMatchObject([
        {
          name: 'BrowserStartError',
          message: 'starting the browser failed: Xvfb failed to start',
        },
      ]);
    });

    // Fails if someone lets the agent run on after its browser ended, or
    // records that run as the agent's own ending.
    it('stops the agent and ends the attempt interrupted when the browser ends under it', async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      let browserEnds = (): void => undefined;
      let release = (): void => undefined;

      const result = await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            startBrowser: () => ({
              events: Readable.from([]),
              errors: Readable.from([]),
              errorTail: new PassThrough(),
              finished: new Promise<void>((resolve) => {
                browserEnds = resolve;
              }),
              recentErrors: () => 'the browser exited',
              producedOutput: () => true,
              firstOutput: Promise.resolve(),
            }),
            start: (started) => {
              setImmediate(() => {
                browserEnds();
              });
              return {
                ...deps.container.start(started),
                finished: new Promise<void>((resolve) => {
                  release = resolve;
                }),
              };
            },
            stop: (name, grace) => {
              if (!isProxy(name) && !isBrowser(name)) release();
              return deps.container.stop(name, grace);
            },
          },
        },
        { ...request(runRoot), browserSetup: 'playwright_mcp' },
      );

      expect(result.outcome).toEqual({
        ending: 'interrupted',
        cause: INTERRUPTED,
      });
      expect(result.failures[0]).toMatchObject({
        name: 'RunInterruptedError',
        message: 'keeping the browser running failed: the browser exited',
      });
      expect(result.parts.browser).toEqual({
        state: 'incomplete',
        note: `${BROWSER_ENDED_EARLY} ${PART_OF_RECORD_LOST}`,
      });
    });

    // Fails if someone takes the browser's digest from anywhere but this
    // runner's deploy settings, or writes it before the browser has stopped.
    it("writes the browser image's digest once the browser has stopped", async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const order: string[] = [];
      let digestWhenStopped: string | undefined;

      await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            stop: async (name, grace) => {
              if (isBrowser(name)) {
                digestWhenStopped = existsSync(
                  join(
                    runRoot,
                    request(runRoot).executionId,
                    'browser',
                    'image-digest.txt',
                  ),
                )
                  ? 'written'
                  : 'absent';
                order.push('browser stopped');
              }
              return deps.container.stop(name, grace);
            },
          },
        },
        { ...request(runRoot), browserSetup: 'playwright_mcp' },
      );

      expect(order).toEqual(['browser stopped']);
      expect(digestWhenStopped).toBe('absent');
      expect(
        await readFile(
          join(
            runRoot,
            request(runRoot).executionId,
            'browser',
            'image-digest.txt',
          ),
          'utf8',
        ),
      ).toBe(`argus/run-browser@sha256:${'d'.repeat(64)}\n`);
    });

    // Fails if someone stops storing the browser's run-network address, or
    // writes it while the browser could still change it: judging tells the
    // browser's page loads from its other requests by it (optimisation D6).
    it("writes the browser's run-network address once the browser has stopped", async () => {
      const runRoot = await newRoot();
      const deps = workingDependencies(runRoot);
      const addressFile = join(
        runRoot,
        request(runRoot).executionId,
        'browser',
        'address.txt',
      );
      let whenStopped: boolean | undefined;

      await executeRun(
        {
          ...deps,
          container: {
            ...deps.container,
            stop: async (name, grace) => {
              if (isBrowser(name)) whenStopped = existsSync(addressFile);
              return deps.container.stop(name, grace);
            },
          },
        },
        { ...request(runRoot), browserSetup: 'playwright_mcp' },
      );

      expect(whenStopped).toBe(false);
      expect(await readFile(addressFile, 'utf8')).toBe('10.77.0.3\n');
    });

    // Fails if someone takes the marker out of the stream's pipeline: the
    // live log is stored as the agent works, before any upload could mark it.
    it('never puts a secret the agent printed into the live log', async () => {
      const runRoot = await newRoot();
      const store = memoryLiveStore();
      const token = 'eyJhbGciOiJIUzI1NiJ9.run-token-for-exe_91c2';
      const deps = workingDependencies(runRoot);

      await executeRun(
        {
          ...deps,
          openLiveLog: liveLogIn(store),
          container: {
            ...deps.container,
            start: (started) => ({
              ...deps.container.start(started),
              events: Readable.from([
                `{"type":"tool_result","content":"ANTHROPIC_API_KEY=${token}"}\n`,
              ]),
            }),
          },
        },
        { ...request(runRoot), secretValues: [token] },
      );

      const live = [...store.files.values()].join('');
      expect(live).toContain('ANTHROPIC_API_KEY=[argus-secret');
      expect(live).not.toContain(token);
    });
  });

  /**
   * The agent can rewrite anything under `/output`, including the files the
   * image leaves there for the runner, and the runner reads them on the host
   * after the container has gone. A link is resolved there, not inside the
   * container, so it reaches whatever the runner can:
   *
   *   ln -sf /proc/self/environ /output/never-started
   *     the runner's own environment, its secret with it, becomes the
   *     failure this host logs and reports to Sentry
   *   rm -rf /output/session && ln -s /var/lib/argus/runs /output/session
   *     every run on the host is stored as this one's record
   *
   * A file stands in for the environment and a directory for the other runs.
   * Everything but the container is the runner's own wiring, so what reaches
   * the report and the store here is what would reach them on a host.
   */
  describe('a link the agent leaves in /output', () => {
    const plantedLinks = [
      ['entrypoint.log', 'environ'],
      ['collection-errors.log', 'environ'],
      ['agent-version', 'environ'],
      ['never-started', 'environ'],
      ['session', 'runs'],
    ] as const;

    it.each(plantedLinks)(
      'is not followed from /output/%s to the host %s',
      async (name, target) => {
        const secret = `host-only-${randomUUID()}`;
        const host = await newRoot();
        await writeFile(join(host, 'environ'), `RUNNER_SECRET=${secret}\n`);
        await mkdir(join(host, 'runs', 'another-run'), { recursive: true });
        await writeFile(
          join(host, 'runs', 'another-run', 'transcript.jsonl'),
          `{"said":"${secret}"}\n`,
        );

        const runRoot = await newRoot();
        // The store creates its own root and refuses one that already exists.
        const records = join(await newRoot(), 'records');
        const { runDependencies } = await composeRunner(
          readRunnerConfig({
            AGENTRAIL_RUN_ROOT: runRoot,
            AGENTRAIL_RECORD_ROOT: records,
          }),
          { command: () => undefined, problem: () => undefined },
        );
        const container = workingDependencies(runRoot).container;
        const run = request(runRoot);

        const result = await executeRun(
          {
            ...runDependencies,
            container: {
              ...container,
              start: (started) => ({
                ...container.start(started),
                finished: (async () => {
                  const output = started.workspace.output;
                  // The image makes this first, as both real images do.
                  await mkdir(join(output, 'session'));
                  // Then the agent swaps one of the image's paths for a link.
                  await rm(join(output, name), {
                    recursive: true,
                    force: true,
                  });
                  await symlink(join(host, target), join(output, name));
                  // And the image's last step, as both real images do: without
                  // it the record would be incomplete for another reason.
                  await writeFile(join(output, 'session-collected'), '');
                })(),
              }),
            },
            onStage: () => undefined,
          },
          { ...run, recordPrefix: 'records/run/execution/' },
        );

        const note = incompleteParts(result.parts)
          .map(([, said]) => said)
          .join(' ');
        const reported = result.failures
          .map((failure) => failure.message)
          .join('\n');
        expect(result.outcome.cause, 'the ending cause').not.toContain(secret);
        expect(reported, 'what is logged and reported').not.toContain(secret);
        expect(
          result.agentReportedVersion ?? '',
          'the agent version',
        ).not.toContain(secret);
        expect(result.imageNotes.join('\n'), 'the image notes').not.toContain(
          secret,
        );
        expect(note, 'the evidence note').not.toContain(secret);
        expect(await everythingIn(records), 'what was stored').not.toContain(
          secret,
        );
        // Not read, and not silently skipped either: the record says so, and
        // the report names the file.
        expect(note, 'a complete record').not.toBe('');
        expect(reported).toContain(
          join(runRoot, run.executionId, 'output', name),
        );
      },
    );
  });
});

/** Every file under a directory, as text: whatever a store ended up holding. */
async function everythingIn(directory: string): Promise<string> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const contents = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
  );
  return contents.join('\n');
}

/**
 * Containers beside the agent as the real proxy and browser behave: each
 * says it is up at once and ends only when it is stopped. One that ended by
 * itself would read as one that died under the agent.
 */
function proxies(): {
  start: () => StartedContainer;
  stop: () => void;
} {
  let end = (): void => undefined;
  return {
    start: () => {
      const finished = new Promise<void>((resolve) => {
        end = resolve;
      });
      return {
        events: Readable.from(['{"type":"started"}\n']),
        errors: Readable.from([]),
        errorTail: new PassThrough(),
        finished,
        recentErrors: () => '',
        producedOutput: () => true,
        firstOutput: Promise.resolve(),
      };
    },
    stop: () => {
      end();
    },
  };
}

function isProxy(name: string): boolean {
  return name.endsWith('-proxy');
}

function isBrowser(name: string): boolean {
  return name.endsWith('-browser');
}

/** A run with no seeds, sign-in, state reads or browser. */
const PLAIN: PartsThatApply = {
  setup: false,
  state_read: false,
  browser: false,
};

function sink(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

/** Each incomplete part with its note, in part order. */
function incompleteParts(parts: RecordParts): [string, string][] {
  return Object.entries(parts).flatMap(([part, state]) =>
    state.state === 'incomplete'
      ? [[part, state.note] as [string, string]]
      : [],
  );
}
