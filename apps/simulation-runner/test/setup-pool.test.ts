import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { composeSetupDaemon } from '../src/composition.js';
import {
  readDaemonMode,
  readRunnerConfig,
  readWorkPool,
  RunnerConfigurationError,
} from '../src/config.js';

/**
 * How a runner becomes a setup-pool runner (`AGENTRAIL_WORK_POOL=sdk_setup`):
 * the settings it reads and what it needs to start. The setup job gives it
 * no base image, prepared image repository or browser image.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const silent = {
  event: () => undefined,
  problem: () => undefined,
  retrying: () => undefined,
};

describe('the setup pool’s settings', () => {
  // Fails if someone reads a mistyped pool as the simulation pool, whose
  // work a setup host must never claim, or the reverse.
  it('refuses a pool it does not know', () => {
    expect(readWorkPool({})).toBe('simulations');
    expect(readWorkPool({ AGENTRAIL_WORK_POOL: 'sdk_setup' })).toBe(
      'sdk_setup',
    );
    expect(() => readWorkPool({ AGENTRAIL_WORK_POOL: 'sdk-setup' })).toThrow(
      RunnerConfigurationError,
    );
  });

  // Fails if someone lets a mistyped value turn no-new-privileges off: the
  // safe side of a setting a person got wrong is on.
  it('keeps no-new-privileges on unless it is turned off by name', () => {
    const read = (value: string | undefined) =>
      readRunnerConfig(
        value === undefined
          ? {}
          : { AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES: value },
      ).AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES;
    expect(read(undefined)).toBe(true);
    expect(read('no')).toBe(true);
    expect(read('false')).toBe(false);
  });
});

describe('a setup-pool daemon', () => {
  // Fails if someone has the setup pool start as the simulation daemon does,
  // which refuses to start without the images a setup job is never given.
  it('starts with no base image, prepared image repository or browser image, and needs the gateway’s subnets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-setup-pool-'));
    roots.push(root);
    const environment = {
      AGENTRAIL_RUN_ROOT: join(root, 'runs'),
      AGENTRAIL_RECORD_ROOT: join(root, 'records'),
    };
    const input = (extra: Record<string, string>) => ({
      config: readRunnerConfig({ ...environment, ...extra }),
      mode: readDaemonMode({ AGENTRAIL_WORKER_MODE: 'service' }),
      scope: undefined,
      runnerId: 'runner',
      runnerSecret: 'a-setup-runner-secret-of-thirty-two-characters',
      observe: silent,
      commands: { command: () => undefined, problem: () => undefined },
      now: () => new Date(),
    });
    await expect(
      composeSetupDaemon(input({ AGENTRAIL_GATEWAY_ALB_CIDRS: '10.0.0.0/24' })),
    ).resolves.toMatchObject({ runnerId: 'runner', heartbeatMs: 30_000 });
    await expect(composeSetupDaemon(input({}))).rejects.toThrow(
      RunnerConfigurationError,
    );
  });
});
