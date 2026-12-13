import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  SdkSetupAssignment,
  SdkSetupRunnerReport,
  SimulationLeaseResponse,
} from '@agentrail/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSetupContainers } from '../src/container/agent-container.js';
import type { RunningAttempt } from '../src/claim/claim-loop.js';
import { ControlPlaneError } from '../src/claim/control-client.js';
import { setupAttempt } from '../src/claim/setup-attempt.js';
import { startSetupClaimLoop } from '../src/claim/setup-claim-loop.js';
import type { SetupControlClient } from '../src/claim/setup-control-client.js';

/**
 * The setup pool's loop and one attempt's report, with the control plane
 * faked and no Docker: what they own is ordering, the lease and the report,
 * never a container.
 */

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

const ATTEMPT = '0196f9a0-0000-7000-8000-000000000001';

function assignment(credentialExpiresAt: string): SdkSetupAssignment {
  return {
    attemptId: ATTEMPT,
    clone: {
      url: 'https://github.com/example-org/web.git',
      ref: 'main',
      token: 'clone-token',
      expiresAt: '2036-01-01T00:00:00.000Z',
      revokeUrl: 'https://api.github.com/installation/token',
    },
    snapshot: {} as SdkSetupAssignment['snapshot'],
    instructionPackVersion: '1',
    instructions: 'Set up the SDK.',
    allowedHosts: ['registry.npmjs.org'],
    image: 'argus/run-claude-code@sha256:' + '0'.repeat(64),
    model: 'claude-sonnet-5-5',
    timeBudgetSeconds: 900,
    environment: {},
    gateway: { host: 'gateway.test', port: 3002 },
    credentialExpiresAt,
    recordPrefix: `setup-records/${ATTEMPT}/`,
    leaseExpiresAt: '2036-01-01T00:00:00.000Z',
  };
}

const silent = {
  event: () => undefined,
  problem: () => undefined,
  retrying: () => undefined,
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('the setup pool’s loop', () => {
  // Fails if someone ignores a heartbeat's `lost`: the attempt would run on,
  // spending on work the API has ended or given to another runner, and the
  // slot would never ask again.
  it('stops an attempt whose lease is lost, then ends once the API answers empty', async () => {
    const claims: (SdkSetupAssignment | null)[] = [
      assignment('2036-01-01T00:00:00.000Z'),
      null,
    ];
    let stoppedFor: 'lost' | 'stopping' | undefined;
    const control: SetupControlClient = {
      claim: () => Promise.resolve({ assignment: claims.shift() ?? null }),
      heartbeat: (): Promise<SimulationLeaseResponse> =>
        Promise.resolve({ kind: 'lost' }),
      report: () => Promise.reject(new Error('a lost attempt reports nothing')),
    };
    const loop = startSetupClaimLoop(
      {
        runnerId: 'runner',
        control,
        attempt: (): RunningAttempt => {
          let stop = (): void => undefined;
          return {
            // Ends only when it is stopped, as a container does.
            finished: new Promise<void>((resolve) => {
              stop = resolve;
            }),
            abandon: (reason) => {
              stoppedFor = reason;
              stop();
            },
          };
        },
        heartbeatMs: 5,
        idlePollMs: 5,
        observe: silent,
        wait: () => Promise.resolve(),
      },
      true,
    );
    await loop.stopped;
    expect(stoppedFor).toBe('lost');
    expect(loop.exhausted).toBe(true);
  });
});

// Fails if service-mode claim refusals are logged as ordinary retries.
it('reports a refused setup claim as a problem in service mode', async () => {
  const refusal = new ControlPlaneError('/internal/sdk-setup/claim', 403, null);
  const observe = { ...silent, problem: vi.fn(), retrying: vi.fn() };
  const polled = Promise.withResolvers<void>();
  const loop = startSetupClaimLoop(
    {
      runnerId: 'runner',
      control: {
        claim: () => Promise.reject(refusal),
        heartbeat: () => Promise.reject(new Error('nothing beats here')),
        report: () => Promise.reject(new Error('nothing reports here')),
      },
      attempt: () => {
        throw new Error('nothing starts here');
      },
      heartbeatMs: 5,
      idlePollMs: 5,
      observe,
      wait: (_ms, signal) => {
        polled.resolve();
        return new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      },
    },
    false,
  );
  await polled.promise;
  loop.stopClaiming();
  await loop.stopped;
  expect(observe.problem).toHaveBeenCalledExactlyOnceWith(
    { message: 'the control plane refused a setup claim' },
    refusal,
  );
  expect(observe.retrying).not.toHaveBeenCalled();
});

describe('one setup attempt', () => {
  // Fails if someone gives up the report at the first 5xx: a finished
  // attempt would then lapse as though its host had died. A repeat is safe,
  // since the API answers one it already has `replayed`.
  it('sends its ending again until the control plane takes it, and deletes its folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-setup-attempt-'));
    roots.push(root);
    await mkdir(join(root, ATTEMPT, 'workspace'), { recursive: true });
    const reports: SdkSetupRunnerReport[] = [];
    const revoked: string[] = [];
    const control: SetupControlClient = {
      claim: () => Promise.reject(new Error('nothing is claimed here')),
      heartbeat: () => Promise.reject(new Error('nothing beats here')),
      report: (report) => {
        reports.push(report);
        return reports.length < 3
          ? Promise.reject(
              new ControlPlaneError('/internal/sdk-setup/report', 503, null),
            )
          : Promise.resolve({ kind: 'recorded' });
      },
    };
    // A credential that dies before the agent's time is up: the attempt
    // ends before any container, which is what lets this run with none.
    const running = setupAttempt(
      {
        runnerId: 'runner',
        control,
        setup: {
          setupRoot: root,
          container: {} as never,
          setupContainers: {} as never,
          store: {} as never,
          revokeCloneToken: (clone) => {
            revoked.push(clone.token);
            return Promise.resolve();
          },
          noNewPrivileges: true,
          stopGraceSeconds: 1,
          now: () => new Date('2036-01-01T00:00:00.000Z'),
        },
        observe: silent,
        reportBackoffMs: 1,
        wait: () => Promise.resolve(),
        now: () => new Date('2036-01-01T00:00:00.000Z'),
      },
      assignment('2036-01-01T00:05:00.000Z'),
    );
    await running.finished;
    expect(reports).toHaveLength(3);
    expect(new Set(reports.map((report) => JSON.stringify(report))).size).toBe(
      1,
    );
    expect(reports[0]).toMatchObject({
      attemptId: ATTEMPT,
      ending: 'could_not_start',
    });
    expect(revoked).toEqual(['clone-token']);
    await expect(stat(join(root, ATTEMPT))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

// Fails if the runner gives up deleting a folder that a container owns.
it('empties the attempt with its image after the host cannot delete its files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'argus-setup-attempt-'));
  roots.push(root);
  const attemptFolder = join(root, ATTEMPT);
  const containerFolder = join(attemptFolder, 'home', '.pki', 'nssdb');
  await mkdir(containerFolder, { recursive: true });
  vi.mocked(rm).mockRejectedValueOnce(
    Object.assign(
      new Error('permission denied removing container-owned NSS directory'),
      { code: 'EACCES' },
    ),
  );
  const attempt = assignment('2036-01-01T00:05:00.000Z');
  const emptyFolder = vi.fn(async () => {
    await rm(join(attemptFolder, 'home'), { recursive: true, force: true });
  });
  const setupContainers = {
    ...createSetupContainers(
      'unused',
      { command: () => undefined, problem: () => undefined },
      'test',
    ),
    emptyFolder,
  };
  const now = () => new Date('2036-01-01T00:00:00.000Z');
  const running = setupAttempt(
    {
      runnerId: 'runner',
      control: {
        claim: () => Promise.reject(new Error('nothing is claimed here')),
        heartbeat: () => Promise.reject(new Error('nothing beats here')),
        report: () => Promise.resolve({ kind: 'recorded' }),
      },
      setup: {
        setupRoot: root,
        container: {} as never,
        setupContainers,
        store: {} as never,
        revokeCloneToken: () => Promise.resolve(),
        noNewPrivileges: true,
        stopGraceSeconds: 1,
        now,
      },
      observe: silent,
      reportBackoffMs: 1,
      wait: () => Promise.resolve(),
      now,
    },
    attempt,
  );
  await running.finished;
  expect(emptyFolder).toHaveBeenCalledExactlyOnceWith({
    name: `argus-run-setup-${ATTEMPT}-cleanup`,
    image: attempt.image,
    folder: attemptFolder,
  });
  await expect(stat(attemptFolder)).rejects.toMatchObject({ code: 'ENOENT' });
});
