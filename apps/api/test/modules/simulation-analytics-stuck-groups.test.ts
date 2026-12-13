import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  stuckGroups,
  type FailureRow,
} from '../../src/modules/simulation-analytics/stuck-groups.js';

// Labelled: Mailer's runs on wf_send_email v1. Run run_a hit the same 422 on
// POST /emails twice; run_b hit it once; run_c's own code threw; run_d had
// no API key.
const VERSION = '0198f3a0-0000-7000-8000-000000000001';
const contents = new Map([
  [VERSION, { steps: [] } as unknown as WorkflowContent],
]);

function failure(fields: Partial<FailureRow>): FailureRow {
  return {
    runId: 'run_a',
    agentModelId: 'am_codex',
    productKey: 'mailer',
    workflowVersionId: VERSION,
    seq: 41,
    stepKey: null,
    surface: 'api',
    failureKind: 'product_api_error',
    responseStatus: 422,
    errorCode: 'validation_error',
    subjectPlace: 'POST /emails',
    responseText: null,
    matchedAlternativeKey: null,
    ...fields,
  };
}

describe('where agents get stuck', () => {
  // Fails if someone counts a group's runs per failed step instead of per
  // run, per pair or per product (run_a's two 422s are one Mailer run).
  it('counts a run once per group, per pair and per product, and keeps product problems apart', () => {
    const groups = stuckGroups(
      [
        failure({ seq: 41 }),
        failure({ seq: 44 }),
        failure({
          runId: 'run_b',
          agentModelId: 'am_claude',
          productKey: 'audiences',
          seq: 12,
        }),
        failure({
          runId: 'run_d',
          seq: 3,
          surface: 'cli',
          failureKind: 'missing_credentials',
          responseStatus: 401,
          errorCode: 'missing_api_key',
          subjectPlace: 'mailer emails send',
        }),
        failure({
          runId: 'run_c',
          seq: 9,
          surface: 'sdk',
          failureKind: 'agent_code',
          responseStatus: null,
          errorCode: null,
          subjectPlace: null,
          responseText:
            "TypeError: Cannot read properties of undefined (reading 'id')",
        }),
      ],
      contents,
    );

    expect(groups).toMatchObject([
      {
        failureKind: 'product_api_error',
        productProblem: true,
        runs: 2,
        failedSteps: 3,
        pairs: [
          { agentModelId: 'am_codex', runs: 1 },
          { agentModelId: 'am_claude', runs: 1 },
        ],
        products: [
          { productKey: 'mailer', runs: 1 },
          { productKey: 'audiences', runs: 1 },
        ],
      },
      { failureKind: 'missing_credentials', productProblem: true, runs: 1 },
      { failureKind: 'agent_code', productProblem: false, runs: 1 },
    ]);
  });
});
