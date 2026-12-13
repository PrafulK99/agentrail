import { NonRetriableError, type Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { RUN_JUDGED } from '../../../modules/simulation-judging/judging-events.js';
import {
  checksVerdict,
  knownGoodFailedVerdict,
  nextAfterJudgments,
  nextAfterRecord,
  knownGoodFailure,
} from '../../../modules/workflows/gate-decision.js';
import {
  GATE_WAIT_BUFFER_SECONDS,
  type GateRunService,
  type GateService,
  type GateVerdict,
  type StoppedAt,
} from '../../../modules/workflows/gate-service.js';
import {
  GATES_REQUESTED,
  gatesRequestedSchema,
  WORKFLOW_VERSION_READY,
  type WorkflowVersionReady,
} from '../../../modules/workflows/generation-events.js';
import { EventContractError } from '../../event-contract-error.js';
import { KNOWN_GOOD_FAILED } from '../brand-vaults/research.js';

/**
 * A gate run has no judgment when its wait ended: it never started, or its
 * judging failed. The version stays gating, and in use, until a later
 * version is stored; it is never marked failed for this.
 */
export class GatePendingError extends NonRetriableError {
  override readonly name = 'GatePendingError';
}

/**
 * `workflow-gates`: launch
 * the known-good repeats and the do-nothing run, wait for each run's
 * judgment, read it, check, and write the verdict. The decisions are
 * `gate-decision.ts`'s; this keeps the steps and waits. The run ids live in
 * the function's own state; nothing stores a gate round.
 */
export function createWorkflowGatesFunction(
  inngest: Inngest,
  input: {
    readonly gates: Pick<GateService, 'recordVerdict'>;
    readonly runs: GateRunService;
    /** `SIMULATION_TIME_BUDGET_SECONDS`: a gate run's own budget. */
    readonly timeBudgetSeconds: number;
  },
) {
  const { gates, runs } = input;
  const timeout = `${String(input.timeBudgetSeconds + GATE_WAIT_BUFFER_SECONDS)}s`;

  return inngest.createFunction(
    {
      id: 'workflow-gates',
      retries: 4,
      concurrency: [{ limit: 1, key: 'event.data.workflowVersionId' }],
      triggers: [{ event: GATES_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = gatesRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('Workflow gates contract failed', {
          cause: parsed.error,
        });
      const { orgId, workspaceId, workflowVersionId } = parsed.data;
      const scope = { orgId, workspaceId };

      const launched = await step.run('launch', () =>
        withDatabaseErrorTranslation(() =>
          runs.launch(scope, workflowVersionId),
        ),
      );
      if (launched.kind === 'not_gated') return { kind: 'not_gated' as const };
      const all = [...launched.knownGood, launched.doNothing];

      // The event only wakes the function early: a run judged before its
      // wait began is still read below, so a missed event costs only time.
      await Promise.all(
        all.map((runId) =>
          step.waitForEvent(`wait:${runId}`, {
            event: RUN_JUDGED,
            if: `async.data.runId == "${runId}"`,
            timeout,
          }),
        ),
      );
      const read = (runId: string) =>
        step.run(`read:${runId}`, () =>
          withDatabaseErrorTranslation(() => runs.readRun(scope, runId)),
        );
      const [knownGood, doNothing] = await Promise.all([
        Promise.all(
          launched.knownGood.map(async (runId) => ({
            runId,
            judgment: await read(runId),
          })),
        ),
        read(launched.doNothing),
      ]);

      let verdict: GateVerdict;
      let stoppedAt: StoppedAt | null = null;
      let knownGoodFailed = false;
      // A gate launched before proven versions existed replays a saved
      // launch with no `proof`: it launched known-good runs, so it is read
      // as one.
      const proof = launched.proof ?? null;
      if (proof !== null) {
        // Proven: the proof's record is the known-good; only the do-nothing
        // run was launched.
        const next = nextAfterRecord({ doNothing });
        if (next.kind === 'pending')
          throw new GatePendingError(
            'A gate run has no judgment: the version stays gating',
          );
        verdict =
          next.kind === 'verdict'
            ? next.verdict
            : checksVerdict(
                (
                  await step.run('checks', () =>
                    withDatabaseErrorTranslation(() =>
                      runs.checkProof(scope, workflowVersionId, proof),
                    ),
                  )
                ).checks,
              );
      } else {
        const next = nextAfterJudgments({ knownGood, doNothing });
        if (next.kind === 'pending')
          throw new GatePendingError(
            'A gate run has no judgment: the version stays gating',
          );
        const check = (runId: string) =>
          step.run('checks', () =>
            withDatabaseErrorTranslation(() =>
              runs.checkRun(scope, workflowVersionId, runId),
            ),
          );
        if (next.kind === 'known_good_failed') {
          knownGoodFailed = true;
          stoppedAt = (await check(next.runId)).stoppedAt;
          verdict = knownGoodFailedVerdict(stoppedAt);
        } else if (next.kind === 'verdict') {
          verdict = next.verdict;
        } else {
          verdict = checksVerdict(
            (await check(next.shortest.runId)).checks,
            next.shortest,
          );
        }
      }

      const outcome = await step.run('verdict', () =>
        withDatabaseErrorTranslation(() =>
          gates.recordVerdict(scope, workflowVersionId, verdict),
        ),
      );

      if (outcome.kind === 'recorded' && outcome.turnedReady) {
        const ready: WorkflowVersionReady = {
          schemaVersion: 1,
          ...scope,
          workflowVersionId,
        };
        await step.sendEvent('send-version-ready', {
          name: WORKFLOW_VERSION_READY,
          data: ready,
        });
      }

      // Only a version written from the docs tells the vault: research can
      // read a docs page again, but cannot improve a step seen in the product.
      if (outcome.kind === 'recorded' && knownGoodFailed) {
        const { capabilityKey, fromDocs } = await step.run(
          'capability-and-source',
          () =>
            withDatabaseErrorTranslation(async () => ({
              capabilityKey: await runs.capabilityOf(scope, workflowVersionId),
              fromDocs: await runs.fromDocs(scope, workflowVersionId),
            })),
        );
        // A workflow with no capability has no job for the vault to research.
        if (capabilityKey !== null && fromDocs)
          await step.sendEvent('send-known-good-failed', {
            name: KNOWN_GOOD_FAILED,
            data: {
              schemaVersion: 1 as const,
              ...scope,
              versionId: workflowVersionId,
              capabilityKey,
              ...knownGoodFailure(stoppedAt),
            },
          });
      }

      return { kind: verdict.kind, runs: all.length };
    },
  );
}
