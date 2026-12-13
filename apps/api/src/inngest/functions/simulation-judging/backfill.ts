import type { SimulationJudgingService } from '../../../modules/simulation-judging/judging-service.js';
import { InvariantViolationError } from '../../../errors/index.js';
import type { GetStepTools, Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type {
  IdPage,
  JudgingHistoryService,
} from '../../../modules/simulation-judging/history-service.js';
import {
  JUDGING_BACKFILL_REQUESTED,
  judgingBackfillRequestedSchema,
  RUN_JUDGING_REQUESTED,
  type JudgingBackfillRequested,
  type RunJudgingRequested,
} from '../../../modules/simulation-judging/judging-events.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * Runs read and sent per step, each one event. Paging keeps every step's
 * saved result small however long a workspace's history grows.
 */
const PAGE = 500;

/**
 * Judges one workspace's history again, as `support:judging` asks: answers
 * on an earlier version of their question or fact, or questions whose
 * judging failed, each run for those kinds only; or every run judged against
 * another vault version than the plan's, for every kind, against that one.
 */
export function createSimulationJudgingBackfillFunction(
  inngest: Inngest,
  history: JudgingHistoryService,
  pageSize = PAGE,
  phaseBackfill?: SimulationJudgingService['phaseBackfill'],
) {
  return inngest.createFunction(
    {
      id: 'simulation-judging-backfill',
      retries: 4,
      concurrency: [{ limit: 1, key: 'event.data.workspaceId' }],
      triggers: [{ event: JUDGING_BACKFILL_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = judgingBackfillRequestedSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError('Judging backfill contract failed', {
          cause: parsed.error,
        });
      }
      const backfill = parsed.data;
      const { orgId, workspaceId } = backfill;
      if (backfill.reason === 'phases') {
        return backfillCurrentPhases(step, phaseBackfill, backfill, pageSize);
      }
      if (
        backfill.reason === 'conclusions' ||
        backfill.reason === 'billing_cleanup'
      ) {
        let after: string | null = null;
        let updated = 0;
        for (let index = 0; ; index += 1) {
          const page: IdPage = { after, limit: pageSize };
          // Sequential: the next batch resumes after the last locked run.
          // eslint-disable-next-line no-await-in-loop
          const batch = await step.run(`update-history-${String(index)}`, () =>
            withDatabaseErrorTranslation(() =>
              history.backfillHistoricalBatch(backfill, page),
            ),
          );
          updated += batch.updated;
          if (batch.next === null)
            return { kind: 'updated' as const, runs: updated };
          after = batch.next;
        }
      }
      // Each page of runs, with the event that judges each again.
      const read = async (
        page: IdPage,
      ): Promise<{ runId: string; data: RunJudgingRequested }[]> => {
        const base = {
          schemaVersion: 1 as const,
          orgId,
          workspaceId,
          trigger: 'judged_again' as const,
        };
        if (backfill.reason === 'vault') {
          const versionId = backfill.vaultVersionId;
          const runIds = await history.runsOnOtherVault({
            orgId,
            workspaceId,
            versionId,
            page,
          });
          return runIds.map((runId) => ({
            runId,
            data: { ...base, runId, vaultVersionId: versionId },
          }));
        }
        const runs = await history.runsToJudgeAgain({
          orgId,
          workspaceId,
          reason: backfill.reason,
          kinds: backfill.kinds,
          page,
        });
        return runs.map((run) => ({
          runId: run.runId,
          data: { ...base, runId: run.runId, kinds: run.kinds },
        }));
      };
      let after: string | null = null;
      let sent = 0;
      // Reads a page of runs and sends it, each its own step so a retry
      // repeats only its own, until a page comes back short.
      for (let index = 0; ; index += 1) {
        const page: IdPage = { after, limit: pageSize };
        // Sequential: each page starts after the last run of the one before.
        // eslint-disable-next-line no-await-in-loop
        const runs = await step.run(`find-runs-${String(index)}`, () =>
          withDatabaseErrorTranslation(() => read(page)),
        );
        if (runs.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `send-${String(index)}`,
            runs.map((run) => ({
              id: `rejudge-${event.id}-${run.runId}`,
              name: RUN_JUDGING_REQUESTED,
              data: run.data,
            })),
          );
        }
        sent += runs.length;
        const last = runs.at(-1);
        if (runs.length < pageSize || last === undefined) break;
        after = last.runId;
      }
      return { kind: 'sent' as const, runs: sent };
    },
  );
}

async function backfillCurrentPhases(
  step: GetStepTools<Inngest.Any>,
  phaseBackfill: SimulationJudgingService['phaseBackfill'],
  backfill: Extract<JudgingBackfillRequested, { reason: 'phases' }>,
  pageSize: number,
) {
  if (phaseBackfill === undefined) {
    throw new InvariantViolationError('Phase backfill is not wired');
  }
  const { orgId, workspaceId } = backfill;
  let after: string | null = null;
  let scanned = 0;
  for (let index = 0; scanned < backfill.maxPasses; index += 1) {
    const page: IdPage = {
      after,
      limit: Math.min(pageSize, backfill.maxPasses - scanned),
    };
    // eslint-disable-next-line no-await-in-loop
    const passes = await step.run(`find-phase-passes-${index}`, () =>
      withDatabaseErrorTranslation(() =>
        phaseBackfill.list({ orgId, workspaceId }, page),
      ),
    );
    for (const pass of passes) {
      const scope = { orgId, workspaceId, runId: pass.runId };
      // Save the paid stage separately so a retried write does not call the model again.
      // eslint-disable-next-line no-await-in-loop
      const result = await step.run(`classify-phase-pass-${pass.passId}`, () =>
        withDatabaseErrorTranslation(() => phaseBackfill.classify(scope, pass)),
      );
      // eslint-disable-next-line no-await-in-loop
      await step.run(`save-phase-pass-${pass.passId}`, async () => {
        await withDatabaseErrorTranslation(() =>
          phaseBackfill.save(scope, pass, result),
        );
        return null;
      });
    }
    scanned += passes.length;
    const last = passes.at(-1);
    if (last === undefined || passes.length < page.limit) break;
    after = last.passId;
  }
  return { kind: 'phases' as const, passes: scanned };
}
