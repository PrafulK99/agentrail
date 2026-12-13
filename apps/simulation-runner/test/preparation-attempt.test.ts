import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SimulationPreparationReport } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { ControlPlaneError } from '../src/claim/control-client.js';
import { prepareAttempt } from '../src/claim/preparation-attempt.js';
import { PreparationFailedError } from '../src/prepare/prepare-repository.js';

describe('a preparation attempt', () => {
  it('reports why a preparation failed, and keeps telling the control plane until it takes it', async () => {
    const delivered: SimulationPreparationReport[] = [];
    const problems: Array<{ message: string; error: unknown }> = [];
    let tries = 0;
    const attempt = prepareAttempt(
      {
        runnerId: 'runner-a/boot-1',
        control: {
          claim: () => Promise.reject(new Error('not claimed here')),
          heartbeat: () => Promise.reject(new Error('no run')),
          report: () => Promise.reject(new Error('no run')),
          preparationHeartbeat: () =>
            Promise.reject(new Error('no heartbeat is due')),
          preparationResolved: () => Promise.resolve({ kind: 'build' }),
          probeHeartbeat: () => Promise.reject(new Error('no probe')),
          probeReport: () => Promise.reject(new Error('no probe')),
          inspectionHeartbeat: () => Promise.reject(new Error('no inspection')),
          inspectionReport: () => Promise.reject(new Error('no inspection')),
          inspectionPersona: () => Promise.reject(new Error('no inspection')),
          // Away for a moment, then back.
          preparationReport: (report) => {
            tries += 1;
            if (tries === 1) {
              return Promise.reject(
                new ControlPlaneError('/preparations/report', 503, null),
              );
            }
            delivered.push(report);
            return Promise.resolve({ kind: 'recorded' });
          },
        },
        steps: {
          runRoot: await mkdtemp(join(tmpdir(), 'preparation-attempt-')),
          resolveRevision: () =>
            Promise.resolve({ kind: 'failed', reason: 'no branch named main' }),
          cloneRepository: () =>
            Promise.reject(
              new Error('nothing is cloned after a failed resolve'),
            ),
          pullBaseImage: () => Promise.resolve({ kind: 'present' }),
          buildImage: () =>
            Promise.reject(
              new Error('nothing is built after a failed resolve'),
            ),
        },
        baseImage: 'registry.test/argus/run-base:current',
        imageRepository: 'registry.test/argus/prepared-repositories',
        push: () => Promise.reject(new Error('nothing is pushed')),
        observe: {
          event: () => undefined,
          problem: (problem, error) => {
            problems.push({ message: problem.message, error });
          },
          retrying: () => undefined,
        },
        reportBackoffMs: 0,
        wait: () => Promise.resolve(),
      },
      {
        preparationId: '0193f8c2-0000-4000-8000-0000000000bb',
        url: 'https://example.test/acme/api',
        ref: 'main',
        leaseExpiresAt: '2036-01-01T00:00:00.000Z',
      },
    );
    await attempt.finished;

    expect(tries).toBe(2);
    expect(delivered).toMatchObject([{ outcome: 'failed' }]);
    // The control plane hears only that it failed, so the failing tool's
    // words are reported from here, where nobody else will see them.
    expect(problems.map((problem) => problem.message)).toEqual([
      'the preparation failed',
    ]);
    expect(problems[0]?.error).toBeInstanceOf(PreparationFailedError);
    expect(String((problems[0]?.error as Error).message)).toContain(
      'no branch named main',
    );
  });
});
