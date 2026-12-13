import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import type { SimulationProbeAssignment } from '@agentrail/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  ContainerRuntime,
  StartedContainer,
} from '../src/container/agent-container.js';
import {
  PROBE_TIME_LIMIT_MS,
  PROBE_TIME_LIMIT_REACHED,
  runProbe,
} from '../src/probe/run-probe.js';

/**
 * An install probe's sequence (runtime LLD 11) against a stand-in for Docker:
 * which ending the probe reports, and that a probe abandoned before its
 * container starts never starts it.
 */

const PROBE: SimulationProbeAssignment = {
  probeId: '0195a000-0000-7000-8000-000000000001',
  image: 'registry.test/argus/run-do-nothing@sha256:' + 'a'.repeat(64),
  installCommand: 'npm i -g mailer-cli@2.27.1',
  cli: 'mailer',
  leaseExpiresAt: '2026-11-05T10:01:00.000Z',
};

/** npm's own words for a package that does not exist, as measured. */
const NPM_404 =
  'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/mailer-cli - Not found';

function started(lines: readonly string[]): StartedContainer {
  return {
    events: Readable.from(lines.map((line) => `${line}\n`)),
    errors: Readable.from([]),
    errorTail: new PassThrough(),
    finished: Promise.resolve(),
    recentErrors: () => '',
    producedOutput: () => true,
    firstOutput: Promise.resolve(),
  };
}

function runtime(over: {
  readonly startProxy?: ContainerRuntime['startProxy'];
  readonly ensureImage?: ContainerRuntime['ensureImage'];
  readonly startProbe?: ContainerRuntime['startProbe'];
  readonly stop?: ContainerRuntime['stop'];
  readonly probeLines: readonly string[];
  readonly probeExit: number;
  readonly startedProbes: string[];
}): ContainerRuntime {
  const unused = () => {
    throw new Error('not used by a probe');
  };
  return {
    ensureImage:
      over.ensureImage ?? (() => Promise.resolve({ kind: 'present' })),
    copyPreparedCode: unused,
    commitOverlay: unused,
    createRunNetworks: (names) =>
      Promise.resolve({
        kind: 'created',
        networks: {
          run: {
            name: names.run,
            subnet: '10.200.0.0/24',
            gateway: '10.200.0.1',
          },
          outside: {
            name: names.outside,
            subnet: '10.200.1.0/24',
            gateway: '10.200.1.1',
          },
        },
      }),
    removeNetworks: () => Promise.resolve(),
    startProxy: over.startProxy ?? (() => started(['{"listening":true}'])),
    startBrowser: unused,
    startInspectionBrowser: unused,
    createOutsideNetwork: unused,
    startProbe:
      over.startProbe ??
      ((request) => {
        over.startedProbes.push(request.name);
        return started(over.probeLines);
      }),
    addressOn: () => Promise.resolve({ kind: 'found', address: '10.200.0.2' }),
    execInProxy: unused,
    start: unused,
    stop: over.stop ?? (() => Promise.resolve()),
    readExit: () =>
      Promise.resolve({
        kind: 'exited',
        exitCode: over.probeExit,
        outOfMemory: false,
      }),
    remove: () => Promise.resolve(),
  };
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function runRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'run-probe-'));
  roots.push(root);
  return root;
}

describe('an install probe', () => {
  it("reports a failed install in the installer's own words", async () => {
    const cause = NPM_404 + '\u2028first registry\u2029second registry';
    const result = await runProbe(
      {
        container: runtime({
          probeLines: [JSON.stringify({ failed: cause })],
          probeExit: 3,
          startedProbes: [],
        }),
        runRoot: await runRoot(),
        stopGraceSeconds: 1,
      },
      PROBE,
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'failed', cause });
  });

  // Fails if someone leaves the proxy's or the probe's streams unhandled: a
  // stream that fails mid-probe is an unhandled rejection, which ends every
  // attempt the runner holds, or leaves runProbe with no result, and the
  // probe never reports.
  const resetStream = () => ({
    ...started([]),
    events: new Readable({
      read() {
        this.destroy(new Error('the attach stream was reset'));
      },
    }),
  });
  it.each([
    [
      "the proxy's",
      { startProxy: resetStream },
      "reading the probe's network proxy failed: the attach stream was reset",
    ],
    [
      "the probe's",
      { startProbe: resetStream },
      "reading the probe's output failed: the attach stream was reset",
    ],
  ] as const)(
    'ends could-not-run when %s output fails while the probe runs',
    async (_which, over, message) => {
      const result = await runProbe(
        {
          container: runtime({
            ...over,
            probeLines: [
              JSON.stringify({ commandPath: '', helpText: 'Usage: mailer' }),
            ],
            probeExit: 0,
            startedProbes: [],
          }),
          runRoot: await runRoot(),
          stopGraceSeconds: 1,
        },
        PROBE,
        new AbortController().signal,
      );
      expect(result).toMatchObject({
        kind: 'could-not-run',
        failure: { message },
      });
    },
  );

  it('starts no probe container once it was abandoned during the image pull', async () => {
    const abandoned = new AbortController();
    const startedProbes: string[] = [];
    const result = await runProbe(
      {
        container: runtime({
          ensureImage: () => {
            // A shutdown or a lost lease while the image is pulled.
            abandoned.abort();
            return Promise.resolve({ kind: 'present' });
          },
          probeLines: [JSON.stringify({ commandPath: [], helpText: 'Usage' })],
          probeExit: 0,
          startedProbes,
        }),
        runRoot: await runRoot(),
        stopGraceSeconds: 1,
      },
      PROBE,
      abandoned.signal,
    );
    expect(result).toEqual({ kind: 'abandoned' });
    expect(startedProbes).toEqual([]);
  });

  it('is stopped and ends failed once it passes its time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // An install that never returns: the container ends only when stopped.
      const events = new PassThrough();
      let ended = (): void => undefined;
      const finished = new Promise<void>((resolve) => {
        ended = resolve;
      });
      const startedProbes: string[] = [];
      const result = runProbe(
        {
          container: runtime({
            startProbe: (request) => {
              startedProbes.push(request.name);
              return { ...started([]), events, finished };
            },
            stop: (name) => {
              if (name === startedProbes[0]) {
                events.end();
                ended();
              }
              return Promise.resolve();
            },
            probeLines: [],
            probeExit: 137,
            startedProbes,
          }),
          runRoot: await runRoot(),
          stopGraceSeconds: 1,
        },
        PROBE,
        new AbortController().signal,
      );
      await vi.waitFor(() => {
        expect(startedProbes).toHaveLength(1);
      });
      await vi.advanceTimersByTimeAsync(PROBE_TIME_LIMIT_MS);
      expect(await result).toEqual({
        kind: 'failed',
        cause: PROBE_TIME_LIMIT_REACHED,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends failed at its time limit while the image is still being pulled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pulling = Promise.withResolvers<void>();
      const startedProbes: string[] = [];
      const result = runProbe(
        {
          container: runtime({
            // A registry that never answers.
            ensureImage: () => {
              pulling.resolve();
              return new Promise(() => undefined);
            },
            probeLines: [],
            probeExit: 0,
            startedProbes,
          }),
          runRoot: await runRoot(),
          stopGraceSeconds: 1,
        },
        PROBE,
        new AbortController().signal,
      );
      await pulling.promise;
      await vi.advanceTimersByTimeAsync(PROBE_TIME_LIMIT_MS);
      expect(await result).toEqual({
        kind: 'failed',
        cause: PROBE_TIME_LIMIT_REACHED,
      });
      expect(startedProbes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
