import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { readBlobText } from '../../src/modules/brand-vaults/snapshot-reader.js';
import { captureKey } from '../../src/modules/brand-vaults/capture-repository.js';
import {
  createSimulationProbeService,
  type ProbeReporting,
} from '../../src/modules/simulations/probe-service.js';
import {
  insertOrFindProbes,
  findProbesOfReleases,
} from '../../src/modules/simulations/probe-repository.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { simulationAgentBuilder } from '../support/simulation-builders.js';

/**
 * Install probes as work a runner claims (runtime LLD 11), against a real
 * database: what a report keeps, and what the sweep may end. The help text
 * is Mailer's CLI's own (`agentrail/apps/simulation-runner/test/fixtures/cli-help/`).
 */

const AT = new Date('2026-11-05T10:00:00.000Z');
const MAILER_HELP =
  'Usage: mailer [options] [command]\n\nCommands:\n  emails  Send and manage emails\n';
const MAILER_EMAILS_HELP = 'Usage: mailer emails [options] [command]\n';

async function waitingMailerProbe(runtime: DatabaseRuntime) {
  await simulationAgentBuilder({ name: 'do-nothing' }).insert(runtime.db);
  return runtime.db
    .insertInto('simulation_install_probes')
    .values({
      cli: 'mailer',
      version: '2.27.1',
      install_command: 'npm i -g mailer-cli@2.27.1',
      state: 'waiting',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

async function withCaptureStore(
  run: (reporting: ProbeReporting, sent: string[]) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'probe-captures-'));
  try {
    const sent: string[] = [];
    await run(
      {
        captures: await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('readiness'),
          rootDirectory: root,
        }),
        publisher: {
          publish: (event) => {
            sent.push(event.data.probeId);
            return Promise.resolve();
          },
        },
      },
      sent,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('install probes', () => {
  it('keeps each output as a capture and ends the probe with their ids, and keeps nothing for a probe already ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withCaptureStore(async (reporting, sent) => {
        const probe = await waitingMailerProbe(runtime);
        const service = createSimulationProbeService({
          database: runtime.db,
          reporting,
          leaseSeconds: 60,
          now: () => AT,
        });
        const [claimed] = await service.claim({ runnerId: 'r', capacity: 4 });
        expect(claimed).toMatchObject({
          probeId: probe.id,
          cli: 'mailer',
          installCommand: 'npm i -g mailer-cli@2.27.1',
        });

        const outputs = [
          { commandPath: [], helpText: MAILER_HELP },
          { commandPath: ['emails'], helpText: MAILER_EMAILS_HELP },
        ];
        expect(
          await service.report({
            runnerId: 'r',
            probeId: probe.id,
            outcome: 'probed',
            outputs,
          }),
        ).toEqual({ kind: 'recorded' });

        const ended = await runtime.db
          .selectFrom('simulation_install_probes')
          .selectAll()
          .where('id', '=', probe.id)
          .executeTakeFirstOrThrow();
        expect(ended).toMatchObject({ state: 'ended', runner_id: null });
        const captures = await runtime.db
          .selectFrom('brand_captures')
          .select(['id', 'url', 'sha256'])
          .orderBy('url')
          .execute();
        expect(captures.map(({ url }) => url)).toEqual([
          'cli+npm://mailer-cli@2.27.1/--help',
          'cli+npm://mailer-cli@2.27.1/emails/--help',
        ]);
        expect([...(ended.capture_ids ?? [])].sort()).toEqual(
          captures.map(({ id }) => id).sort(),
        );
        expect(
          await readBlobText(
            reporting.captures,
            captureKey(captures[0]!.sha256),
          ),
        ).toBe(MAILER_HELP);
        expect(sent).toEqual([probe.id]);

        // A second report of the same probe finds it ended: no new capture,
        // no second event.
        expect(
          await service.report({
            runnerId: 'r',
            probeId: probe.id,
            outcome: 'probed',
            outputs,
          }),
        ).toEqual({ kind: 'lost' });
        expect(
          await runtime.db.selectFrom('brand_captures').select('id').execute(),
        ).toHaveLength(2);
        expect(sent).toEqual([probe.id]);
      });
    });
  }, 120_000);

  it('ends a probe whose lease ran out with its cause, and leaves one whose lease is live', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withCaptureStore(async (reporting, sent) => {
        const probe = await waitingMailerProbe(runtime);
        const claimAt = (at: Date) =>
          createSimulationProbeService({
            database: runtime.db,
            reporting,
            leaseSeconds: 60,
            now: () => at,
          });
        await claimAt(AT).claim({ runnerId: 'r', capacity: 1 });

        // 30 s in: the lease is live.
        expect(
          (await claimAt(new Date(AT.getTime() + 30_000)).expireDeadLeases())
            .ended,
        ).toBe(0);
        expect(sent).toEqual([]);
        // 90 s in: it ran out.
        expect(
          (await claimAt(new Date(AT.getTime() + 90_000)).expireDeadLeases())
            .ended,
        ).toBe(1);
        expect(
          await runtime.db
            .selectFrom('simulation_install_probes')
            .select(['state', 'failure_cause'])
            .where('id', '=', probe.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          state: 'ended',
          failure_cause: "The probe's runner stopped answering.",
        });
        expect(sent).toEqual([probe.id]);
      });
    });
  }, 120_000);

  // Fails if someone ends probes waiting under 30 minutes, or stops ending
  // unclaimed ones: research waits for every probe, so a probe no runner
  // takes would hold a research run open for good. Fails too if the sweep
  // stops handing back the probes it ended, which its caller logs and reports.
  it('ends a probe no runner took within 30 minutes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withCaptureStore(async (reporting, sent) => {
        const probe = await waitingMailerProbe(runtime);
        await runtime.db
          .updateTable('simulation_install_probes')
          .set({ created_at: AT })
          .where('id', '=', probe.id)
          .execute();
        const sweepAt = (minutes: number) =>
          createSimulationProbeService({
            database: runtime.db,
            reporting,
            leaseSeconds: 60,
            now: () => new Date(AT.getTime() + minutes * 60_000),
          }).expireDeadLeases();

        expect(await sweepAt(29)).toEqual({ ended: 0, unclaimed: [] });
        expect(await sweepAt(31)).toEqual({
          ended: 1,
          unclaimed: [
            { id: probe.id, install_command: 'npm i -g mailer-cli@2.27.1' },
          ],
        });
        expect(
          await runtime.db
            .selectFrom('simulation_install_probes')
            .select(['state', 'failure_cause'])
            .where('id', '=', probe.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          state: 'ended',
          failure_cause:
            'No runner took the probe for 30 minutes, so it was ended.',
        });
        const release = {
          cli: 'mailer',
          version: '2.27.1',
          installCommand: 'npm i -g mailer-cli@2.27.1',
        };
        const [retry] = await insertOrFindProbes(runtime.db, [release]);
        expect(retry?.state).toBe('waiting');
        expect(retry?.id).not.toBe(probe.id);
        expect(
          await findProbesOfReleases(runtime.db, [
            { ...release, probeId: probe.id },
          ]),
        ).toEqual([]);
        const refreshed = await runtime.db
          .selectFrom('simulation_install_probes')
          .select(['created_at', 'ended_at', 'failure_cause'])
          .where('state', '=', 'waiting')
          .executeTakeFirstOrThrow();
        expect(refreshed.ended_at).toBeNull();
        expect(refreshed.failure_cause).toBeNull();
        expect(refreshed.created_at).not.toEqual(AT);
        expect(sent).toEqual([probe.id]);
      });
    });
  }, 120_000);

  // Fails if someone makes the insert a plain insert: the second
  // workspace's research hits the release's unique key instead of finding
  // the probe already asked for (runtime LLD 11, step 1).
  it("finds a release already probed by another workspace's research rather than inserting a second probe", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const release = {
        cli: 'mailer',
        version: '2.27.1',
        installCommand: 'npm i -g mailer-cli@2.27.1',
      };
      const [first] = await insertOrFindProbes(runtime.db, [release]);
      const [second] = await insertOrFindProbes(runtime.db, [release]);

      expect(second?.id).toBe(first?.id);
      expect(
        await runtime.db
          .selectFrom('simulation_install_probes')
          .select('id')
          .execute(),
      ).toHaveLength(1);
    });
  }, 120_000);
});
