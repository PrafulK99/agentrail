import type { DatabaseRuntime } from '@agentrail/db';

import {
  lockBackfillRuns,
  markHistoricalBillingSkips,
  readHistoricalPasses,
  updateHistoricalConclusions,
  type BackfillBatch,
} from './backfill-repository.js';
import { conclusionOf } from './conclusion.js';
import type { JudgingBackfillRequested } from './judging-events.js';
import { askTypeOf, runValidityOf } from './validity.js';

export type HistoricalBackfillRequest = Extract<
  JudgingBackfillRequested,
  {
    reason: 'conclusions' | 'billing_cleanup';
  }
>;

export function backfillJudgingBatch(
  database: DatabaseRuntime['db'],
  request: HistoricalBackfillRequest,
  page: BackfillBatch['page'],
) {
  return database.transaction().execute(async (tx) => {
    const scope = { orgId: request.orgId, workspaceId: request.workspaceId };
    const mode =
      request.reason === 'conclusions'
        ? request
        : {
            reason: request.reason,
            incident:
              request.incident === undefined
                ? undefined
                : {
                    from: new Date(request.incident.from),
                    to: new Date(request.incident.to),
                  },
          };
    const ids = await lockBackfillRuns(tx, { ...scope, page }, mode);
    if (ids.length === 0) return { updated: 0, next: null };
    const updated =
      request.reason === 'billing_cleanup'
        ? await markHistoricalBillingSkips(tx, scope, ids)
        : await updateHistoricalConclusions(
            tx,
            scope,
            (await readHistoricalPasses(tx, scope, ids)).map((pass) => {
              const askType = askTypeOf(pass);
              const validity = runValidityOf({
                ...pass,
                ended_by_provider_refusal: pass.provider_refusal,
                ended_by_provider_credit:
                  pass.provider_refusal && pass.credit_refusal,
                ended_by_persona_failure: pass.persona_failure,
                // Historical judged passes already reached judging. Missing usage
                // on such a pass is not evidence that the provider was never called.
                never_reached_model: false,
              });
              return {
                id: pass.id,
                askType,
                validity,
                ...(validity === 'valid'
                  ? conclusionOf({
                      askType,
                      observability:
                        pass.record_complete === true
                          ? 'complete'
                          : 'partial_stream',
                      rows: {
                        coverage: pass.coverage,
                        dataPoints: pass.points,
                      },
                    })
                  : { status: 'skipped' as const, conclusion: null }),
              };
            }),
          );
    return {
      updated,
      next: ids.length < page.limit ? null : (ids.at(-1) ?? null),
    };
  });
}
