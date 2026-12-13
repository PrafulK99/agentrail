import type { PhaseResult } from './judged-phases.js';
import type {
  SimulationAskType,
  SimulationRecordObservability,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  endPass,
  currentPassConclusion,
  findPassAttempt,
  insertCoverage,
  insertDataPoints,
  lockRunToJudge,
  publishPass,
  retireCurrentRows,
  type RunScope,
} from './judging-repository.js';
import { conclusionOf } from './conclusion.js';
import type { JudgmentRows } from './judgment-rows.js';

/**
 * The judging job's write step, in one transaction:
 * end the pass judged, retire the run's current rows and coverage of the
 * kinds this pass judged -- only those, so a pass that re-asks one question
 * leaves every other answer current -- insert the new coverage and data
 * points. No shortest path is stored or offered: optimisation measures
 * steps per place with no best run.
 */
/** Why a pass of a replaced attempt kept no answers. */
const SUPERSEDED =
  'The run went back to the queue after a provider refusal; its next attempt is judged instead.';

export async function writeJudgment(
  database: DatabaseRuntime['db'],
  input: RunScope & {
    readonly passId: string;
    readonly recordComplete: boolean;
    readonly rows: JudgmentRows;
    readonly now: Date;
    readonly phases?: PhaseResult;
    readonly presentation?: {
      readonly askType: SimulationAskType;
      readonly observability: SimulationRecordObservability;
      readonly flags: readonly string[];
    };
  },
): Promise<
  | { readonly kind: 'written' }
  | { readonly kind: 'already_written' }
  | { readonly kind: 'superseded' }
> {
  const scope = {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    runId: input.runId,
  };
  return database.transaction().execute(async (transaction) => {
    // Under the run's lock, which a late refusal's requeue also takes: a
    // pass of an attempt the run has since replaced ends without touching
    // the current answers, which are the replacement's to write.
    const run = await lockRunToJudge(transaction, scope);
    const attempt = await findPassAttempt(transaction, {
      ...scope,
      passId: input.passId,
    });
    if (run.state !== 'ended' || run.current_execution_id !== attempt) {
      // A retry finds the pass already ended and is still superseded.
      await endPass(transaction, {
        ...scope,
        passId: input.passId,
        state: 'failed',
        failureCause: SUPERSEDED,
        recordComplete: input.recordComplete,
        now: input.now,
      });
      return { kind: 'superseded' as const };
    }
    const ended = await endPass(transaction, {
      ...scope,
      passId: input.passId,
      state: 'judged',
      failureCause: null,
      recordComplete: input.recordComplete,
      now: input.now,
    });
    // Already ended: this write is a retry of one that committed.
    if (!ended) return { kind: 'already_written' as const };
    await retireCurrentRows(transaction, {
      ...scope,
      kinds: input.rows.coverage.map((row) => row.kind),
    });
    const written = { ...scope, passId: input.passId, now: input.now };
    await insertCoverage(transaction, written, input.rows.coverage);
    await insertDataPoints(transaction, written, input.rows.dataPoints);
    if (input.presentation !== undefined) {
      const previous = await currentPassConclusion(transaction, {
        ...scope,
        executionId: attempt,
        askType: input.presentation.askType,
      });
      const summary = conclusionOf({
        ...input.presentation,
        rows: input.rows,
        ...(previous === undefined ? {} : { previous }),
      });
      await publishPass(transaction, {
        ...written,
        ...input.presentation,
        ...summary,
        validity: 'valid',
        ...(input.phases === undefined
          ? {}
          : { phaseWrite: { result: input.phases, now: input.now } }),
      });
    }
    return { kind: 'written' as const };
  });
}
