import type { SimulationUsageReport } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { ModelPrice } from '../../adapters/models-dev/model-prices.js';
import { recordCompletedAnswer } from './execution-repository.js';
import { spendFor } from '../../ports/model-spend.js';
import { pricesForCall, recordModelSpend } from '../model-spend/index.js';
import { addCallUsage, findUsageExecution } from './usage-repository.js';
import type { SdkSetupGatewayCalls } from '../sdk-setup/index.js';

/**
 * What each provider call spent, as the credential gateway counted it, added
 * to its attempt as it arrives and priced on arrival.
 *
 * Priced at the prices current when the call is recorded, which is what is
 * kept: a price that changes later does not reprice a run that has already
 * happened.
 *
 * A call that completed is the attempt's latest completed answer when it
 * began later than the one kept, in the same transaction as the spend: a
 * provider refusal no later than it no longer stands, whichever of the two
 * arrived first. Usage from a stream that then broke is not completed and
 * moves nothing.
 */
export interface SimulationUsageService {
  record(
    report: SimulationUsageReport,
    callId?: string,
  ): Promise<{
    readonly kind: 'recorded' | 'unknown_execution' | 'call_id_missing';
  }>;
}

export function createSimulationUsageService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** What a model costs; undefined when it has no price. */
  readonly priceOf: (provider: string, model: string) => ModelPrice | undefined;
  /**
   * An id that is no execution may be an SDK setup attempt's: its spend is
   * a `model_spend` row under the attempt, and nothing lands in
   * `simulation_execution_usage`.
   */
  readonly setupAttempts?: Pick<SdkSetupGatewayCalls, 'recordUsage'>;
  readonly now?: () => Date;
}): SimulationUsageService {
  const now = deps.now ?? (() => new Date());
  return {
    record: async (report, callId) => {
      const outcome = await recordForExecution(report, callId);
      if (outcome.kind !== 'unknown_execution' || !deps.setupAttempts)
        return outcome;
      return deps.setupAttempts.recordUsage({
        report,
        callId,
        prices: pricesForCall(
          deps.priceOf(report.provider, report.model),
          report,
        ),
      });
    },
  };

  function recordForExecution(report: SimulationUsageReport, callId?: string) {
    return deps.database.transaction().execute(async (transaction) => {
      const at = now();
      const prices = pricesForCall(
        deps.priceOf(report.provider, report.model),
        report,
      );
      if (callId !== undefined) {
        const execution = await findUsageExecution(
          transaction,
          report.executionId,
        );
        if (execution === undefined)
          return { kind: 'unknown_execution' as const };
        const recorded = await recordModelSpend(transaction, {
          attribution: spendFor.simulationAgent(
            { orgId: execution.org_id, workspaceId: execution.workspace_id },
            execution.run_id,
          ),
          callId,
          provider: report.provider,
          model: report.model,
          occurredAt: new Date(report.answeredAt),
          amount: { tokens: report, prices },
        });
        if (!recorded) return { kind: 'recorded' as const };
      }
      const added = await addCallUsage(transaction, {
        ...report,
        prices,
        now: at,
      });
      if (added === undefined) return { kind: 'unknown_execution' as const };
      if (report.completed) {
        await recordCompletedAnswer(transaction, {
          orgId: added.org_id,
          workspaceId: added.workspace_id,
          runId: added.run_id,
          executionId: added.execution_id,
          answeredAt: new Date(report.answeredAt),
          now: at,
        });
      }
      return { kind: 'recorded' as const };
    });
  }
}
