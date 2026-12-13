import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createPrCheckLookFunction } from '../../../../src/inngest/functions/pr-checks/look.js';
import type {
  PrCheckService,
  PrCheckTarget,
} from '../../../../src/modules/pr-checks/index.js';
import { SIMULATION_TEST_RUN_SETTLED } from '../../../../src/modules/simulation-tests/index.js';

/**
 * `pr-check-look` failing for good after it started its entries' tests
 * (decided 2026-11-16: "cancel it"): mailer-node #1193's check, whose
 * one entry's test `tst_7` still has queued runs.
 */

const ORG = '01900000-0000-7000-8000-0000000000a0';
const WORKSPACE = '01900000-0000-7000-8000-0000000000b0';
const CHECK = '01900000-0000-7000-8000-0000000000c0';
const TEST = '01900000-0000-7000-8000-0000000000d0';
/** The first of the test's queued runs it cancelled. */
const FIRST_QUEUED = '01900000-0000-7000-8000-0000000000e1';

const target: PrCheckTarget = {
  orgId: ORG,
  workspaceId: WORKSPACE,
  installationId: '61234567',
  owner: 'mailer',
  repo: 'mailer-node',
  repository: 'mailer/mailer-node',
  repositoryId: 650221443,
  prNumber: 1193,
  headSha: '1e4377d0000000000000000000000000000000aa',
  baseRef: 'canary',
  baseSha: '71df7e70000000000000000000000000000000cc',
  checkId: CHECK,
  githubCheckRunId: 131400000001,
};

/**
 * The function's `onFailure` handler as a function of its own, triggered by
 * Inngest's failure event: the test engine does not run failure handlers.
 */
function failureEngine(checks: Partial<PrCheckService>) {
  const inngest = new Inngest({
    id: 'pr-check-test',
    logger: pino({ enabled: false }),
  });
  const look = createPrCheckLookFunction(inngest, checks as PrCheckService);
  const { onFailure } = look.opts;
  if (onFailure === undefined) throw new Error('no failure handler');
  return new InngestTestEngine({
    function: inngest.createFunction(
      {
        id: 'pr-check-look-failure',
        triggers: [{ event: 'inngest/function.failed' }],
      },
      onFailure,
    ),
  });
}

describe('a look that fails for good after starting its test', () => {
  // Fails if someone ends the check without cancelling its test, drops the
  // settled event (the test would never end), or writes to GitHub first (a
  // GitHub failure would leave the queued runs to start).
  it('cancels the queued runs and settles the test before it reports', async () => {
    const order: string[] = [];
    const checks: Partial<PrCheckService> = {
      target: vi.fn(() => Promise.resolve(target)),
      endUnfinished: vi.fn(() => {
        order.push('end');
        return Promise.resolve(true);
      }),
      cancel: vi.fn(() => {
        order.push('cancel');
        return Promise.resolve([{ testId: TEST, firstRunId: FIRST_QUEUED }]);
      }),
      reportEarly: vi.fn(() => {
        order.push('report');
        return Promise.resolve();
      }),
    };
    const { ctx, error } = await failureEngine(checks).execute({
      // Sending is Inngest's; the test sees what is sent, not a delivery.
      steps: [{ id: 'send-settled', handler: () => ({ ids: ['evt'] }) }],
      events: [
        {
          name: 'inngest/function.failed',
          data: {
            function_id: 'pr-check-test-pr-check-look',
            run_id: '01JCHECKLOOKRUN0000000000',
            error: { name: 'Error', message: 'Writing the comment failed' },
            event: {
              name: 'pr-check/look',
              data: {
                schemaVersion: 1,
                orgId: ORG,
                workspaceId: WORKSPACE,
                prKey: '61234567-650221443-1193',
                checkId: CHECK,
              },
            },
          },
        },
      ],
    });
    expect(error).toBeUndefined();
    expect(order).toEqual(['end', 'cancel', 'report']);
    expect(checks.cancel).toHaveBeenCalledWith(
      { orgId: ORG, workspaceId: WORKSPACE },
      CHECK,
    );
    expect(ctx.step.sendEvent).toHaveBeenCalledWith('send-settled', [
      {
        name: SIMULATION_TEST_RUN_SETTLED,
        data: {
          schemaVersion: 1,
          orgId: ORG,
          workspaceId: WORKSPACE,
          runId: FIRST_QUEUED,
          testId: TEST,
        },
      },
    ]);
  });
});
