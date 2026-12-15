import type { BlobStore } from '@agentrail/blob-storage';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it } from 'vitest';

import {
  BrandAttemptRunGoneError,
  BrandResearchRunGoneError,
  createBrandRunsGoneSweepFunction,
  RUNS_GONE_GRACE_MS,
} from '../../../../src/inngest/functions/brand-vaults/runs-gone-sweep.js';
import { ATTEMPT_CAUSES } from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import { insertCaptureRequest } from '../../../../src/modules/brand-vaults/capture-repository.js';
import { insertResearchRun } from '../../../../src/modules/brand-vaults/repository.js';
import {
  createResearchService,
  RESEARCH_STOPPED_CAUSE,
} from '../../../../src/modules/brand-vaults/research/research-service.js';
import type {
  ScheduledJob,
  Telemetry,
  TelemetryContext,
} from '../../../../src/observability/reporter.js';
import {
  InngestRunStatusError,
  type InngestRunState,
  type InngestRuns,
} from '../../../../src/ports/inngest-runs.js';
import { T0, withHarness } from '../../../support/brand-attempts.js';

/**
 * The gone-runs sweep against PostgreSQL: it asks Inngest (a fake answering
 * by run id) about the run owning each unended attempt and research run, and
 * ends those whose run is gone. The sandboxes are the recording fake.
 */
describe('brand runs: the gone-runs sweep', () => {
  // Fails if someone drops the sweep or the stored run id, ends a row whose
  // run still runs, touches a row with no run id (made before the column),
  // stops waking an attempt's waiters or stopping its sandbox, or fails a
  // research run without its capture requests or its `research.ended`: a
  // dead row would stay running for good, and a dead research run would
  // block every later run of its workspace (prod, 2026-11-21).
  it('ends attempts and research runs whose Inngest run is gone, and leaves running and unowned rows', async () => {
    await withHarness(
      async ({ attempts, scope, clock, rowOf, published, fake, database }) => {
        const open = async (capabilityKey: string, runId: string | null) => {
          const opened = await attempts.open(
            scope,
            {
              kind: 'job',
              role: 'attemptAgent',
              productKey: 'email',
              capabilityKey,
              surface: 'api',
            },
            runId,
          );
          if (opened.kind !== 'opened') throw new Error('held');
          return opened.attemptId;
        };
        // Opened at T0, so older than the grace when the sweep runs.
        const waitingOnVercel = await open('send-email', 'discovery-run');
        // The attempt's own run claims the row from its opener.
        await attempts.claimRun(scope, waitingOnVercel, 'attempt-run-gone');
        const running = await open('add-domain', 'attempt-run-running');
        const unowned = await open('list-emails', null);
        // Fails if one run Inngest cannot answer for stalls the sweep for
        // every tenant: this one's status throws, and the rest still end.
        const unanswered = await open('get-domain', 'attempt-run-unanswered');

        const research = createResearchService({
          database,
          store: {} as BlobStore,
          findGithubInstallation: () => Promise.resolve(undefined),
          wikidata: { companyItems: () => Promise.resolve(null) },
          addresses: { addressesOf: () => Promise.resolve([]) },
        });
        const goneRun = '019a0000-0000-7000-8000-0000000000d1';
        const unownedRun = '019a0000-0000-7000-8000-0000000000d2';
        await insertResearchRun(database, {
          ...scope,
          runId: goneRun,
          trigger: 'run_feedback',
          inngestRunId: 'research-run-gone',
          now: T0,
        });
        const request = await insertCaptureRequest(database, {
          ...scope,
          researchRunId: goneRun,
          urls: [{ url: 'https://mailer.test/', kind: 'homepage' }],
          now: T0,
        });
        await insertResearchRun(database, {
          ...scope,
          runId: unownedRun,
          trigger: 'weekly',
          inngestRunId: 'placeholder',
          now: T0,
        });
        // A run row from before the column: no owning run.
        await database
          .updateTable('brand_research_runs')
          .set({ inngest_run_id: null })
          .where('id', '=', unownedRun)
          .execute();

        clock.now = new Date(T0.getTime() + RUNS_GONE_GRACE_MS + 60_000);
        const states: Record<string, InngestRunState> = {
          'attempt-run-gone': {
            kind: 'ended',
            status: 'failed',
            endedAt: T0,
          },
          'attempt-run-running': { kind: 'running' },
          'research-run-gone': { kind: 'not_found' },
        };
        const asked: string[] = [];
        const runs: InngestRuns = {
          status: (runId) => {
            asked.push(runId);
            if (runId === 'attempt-run-unanswered')
              return Promise.reject(
                new InngestRunStatusError(
                  true,
                  'Inngest answered HTTP 500: internal error',
                ),
              );
            const state = states[runId];
            if (state === undefined) throw new Error(`asked about ${runId}`);
            return Promise.resolve(state);
          },
        };
        const reported: { error: unknown; context: TelemetryContext }[] = [];
        const checkIns: ScheduledJob[] = [];
        const telemetry: Telemetry = {
          captureException: (error, context) => {
            reported.push({ error, context });
          },
          startCheckIn: () => 'check-in',
          checkIn: (job) => {
            checkIns.push(job);
          },
          flush: () => Promise.resolve(true),
        };
        const fn = createBrandRunsGoneSweepFunction(
          new Inngest({ id: 'argus-runs-gone-sweep-test' }),
          { runs, research, attempts, telemetry, now: () => clock.now },
        );
        const { result, ctx } = await new InngestTestEngine({
          function: fn,
        }).execute({
          events: [
            {
              name: 'inngest/scheduled.timer',
              data: { cron: '*/15 * * * *' },
            },
          ],
          steps: [
            { id: 'send-research-ended', handler: () => ({ ids: ['e1'] }) },
          ],
        });

        expect(result).toEqual({ attempts: 1, research: 1 });
        expect(asked.sort()).toEqual(
          [
            'attempt-run-gone',
            'attempt-run-running',
            'attempt-run-unanswered',
            'research-run-gone',
          ].sort(),
        );
        expect((await rowOf(unanswered)).ended_at).toBeNull();
        expect((await rowOf(waitingOnVercel)).failure_cause).toBe(
          ATTEMPT_CAUSES.functionGone,
        );
        expect((await rowOf(running)).ended_at).toBeNull();
        expect((await rowOf(unowned)).ended_at).toBeNull();
        expect(published.map(({ data }) => data.attemptId)).toEqual([
          waitingOnVercel,
        ]);
        expect([...fake.stops]).toEqual([waitingOnVercel]);

        const runRows = await database
          .selectFrom('brand_research_runs')
          .select(['id', 'ended_at', 'failure_cause'])
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect(runRows.find(({ id }) => id === goneRun)?.failure_cause).toBe(
          RESEARCH_STOPPED_CAUSE,
        );
        expect(
          runRows.find(({ id }) => id === unownedRun)?.ended_at,
        ).toBeNull();
        const requestRow = await database
          .selectFrom('brand_capture_requests')
          .select(['state', 'failure_cause'])
          .where('id', '=', request.id)
          .executeTakeFirstOrThrow();
        expect(requestRow).toEqual({
          state: 'ended',
          failure_cause: RESEARCH_STOPPED_CAUSE,
        });
        expect(ctx.step.sendEvent.mock.calls.map((call) => call[1])).toEqual([
          [
            {
              name: 'brand-vault/research.ended',
              data: { schemaVersion: 1, ...scope, runId: goneRun },
            },
          ],
        ]);

        expect(
          reported.map(({ error }) => (error as Error).name).sort(),
        ).toEqual(
          [
            BrandAttemptRunGoneError.name,
            BrandResearchRunGoneError.name,
            InngestRunStatusError.name,
          ].sort(),
        );
        expect(checkIns).toHaveLength(1);
      },
    );
  });

  // Fails if someone measures the grace from the opening instead of the
  // claim, so a run that just took the row is asked about seconds later, or
  // ends an attempt whose owner changed after the sweep read it: the
  // attempt's own run would lose a row it still holds.
  it('asks only about a claim older than the grace, and ends an attempt only while the gone run owns it', async () => {
    await withHarness(async ({ attempts, scope, clock, rowOf, published }) => {
      const opened = await attempts.open(
        scope,
        {
          kind: 'job',
          role: 'attemptAgent',
          productKey: 'email',
          capabilityKey: 'send-email',
          surface: 'api',
        },
        'discovery-run',
      );
      if (opened.kind !== 'opened') throw new Error('held');
      const { attemptId } = opened;

      // Claimed long after it was opened, then swept a minute later.
      clock.now = new Date(T0.getTime() + 2 * RUNS_GONE_GRACE_MS);
      await attempts.claimRun(scope, attemptId, 'attempt-run');
      const sweptAt = clock.now.getTime() + 60_000;
      expect(
        await attempts.ownedUnended(new Date(sweptAt - RUNS_GONE_GRACE_MS)),
      ).toEqual([]);

      // The sweep read the opener as owner; the attempt's run claimed since.
      const owned = { ...scope, id: attemptId };
      expect(
        await attempts.endGone([{ ...owned, inngestRunId: 'discovery-run' }]),
      ).toEqual([]);
      expect((await rowOf(attemptId)).ended_at).toBeNull();
      expect(published).toEqual([]);
      expect(
        await attempts.endGone([{ ...owned, inngestRunId: 'attempt-run' }]),
      ).toEqual([{ ...owned, inngestRunId: 'attempt-run' }]);
      expect((await rowOf(attemptId)).failure_cause).toBe(
        ATTEMPT_CAUSES.functionGone,
      );
    });
  });
});
