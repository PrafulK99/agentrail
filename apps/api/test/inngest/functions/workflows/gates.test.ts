import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { createWorkflowGatesFunction } from '../../../../src/inngest/functions/workflows/gates.js';
import type {
  GateRunService,
  GateService,
  GateVerdict,
} from '../../../../src/modules/workflows/gate-service.js';

// The gate's own path through its steps; the runs, records and verdict
// store are answered here.
const SCOPE = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const VERSION = '019a0000-0000-7000-8000-0000000000c1';
const ATTEMPT = '01a1fcec-72a7-73dc-85a6-e483de1fe28e';
const notDone = {
  kind: 'judged' as const,
  done: false,
  productTouchingSteps: 0,
};
const done = { kind: 'judged' as const, done: true, productTouchingSteps: 2 };

function setup(launched: Awaited<ReturnType<GateRunService['launch']>>) {
  const verdicts: GateVerdict[] = [];
  const checkProof = vi.fn<GateRunService['checkProof']>(() =>
    Promise.resolve({
      checks: [{ check: 'cut_before_deciding', subject: null, flipped: true }],
    }),
  );
  const checkRun = vi.fn<GateRunService['checkRun']>(() =>
    Promise.resolve({
      checks: [{ check: 'cut_before_deciding', subject: null, flipped: true }],
      stoppedAt: null,
    }),
  );
  const runs: GateRunService = {
    launch: () => Promise.resolve(launched),
    readRun: (_scope, runId) =>
      Promise.resolve(runId === 'do-nothing' ? notDone : done),
    checkRun,
    checkProof,
    fromDocs: () => Promise.resolve(false),
    capabilityOf: () => Promise.resolve('jobboard/apply-to-a-gig'),
  };
  const gates: Pick<GateService, 'recordVerdict'> = {
    recordVerdict: (_scope, _version, verdict) => {
      verdicts.push(verdict);
      return Promise.resolve({ kind: 'recorded', turnedReady: false });
    },
  };
  const engine = new InngestTestEngine({
    function: createWorkflowGatesFunction(
      new Inngest({ id: 'gates-test', eventKey: 'test-event-key' }),
      { gates, runs, timeBudgetSeconds: 1800 },
    ),
    transformCtx: (ctx) => ({
      ...ctx,
      step: {
        ...ctx.step,
        // Each run's judged event is answered here; the read decides.
        waitForEvent: vi.fn(() =>
          Promise.resolve(null),
        ) as unknown as typeof ctx.step.waitForEvent,
      },
    }),
  });
  const requested = {
    name: 'workflows/gates.requested',
    data: { schemaVersion: 1, ...SCOPE, workflowVersionId: VERSION },
  };
  return { engine, requested, verdicts, checkProof, checkRun };
}

describe('workflow-gates', () => {
  // Fails if someone reads a proven version through known-good runs it
  // never launched, or checks anything but the proof's own record.
  it('checks a proven version on its proof’s record and passes it with no shortest run', async () => {
    const { engine, requested, verdicts, checkProof, checkRun } = setup({
      kind: 'launched',
      knownGood: [],
      doNothing: 'do-nothing',
      proof: { kind: 'attempt', attemptId: ATTEMPT },
    });
    await engine.execute({ events: [requested] });
    expect(checkProof).toHaveBeenCalledWith(SCOPE, VERSION, {
      kind: 'attempt',
      attemptId: ATTEMPT,
    });
    expect(checkRun).not.toHaveBeenCalled();
    expect(verdicts).toEqual([{ kind: 'ready' }]);
  });

  // Fails if a gate launched before proven versions existed, whose saved
  // launch has no proof, is taken for a proven one when it replays.
  it('reads a gate launched before proven versions existed through its known-good runs', async () => {
    const { engine, requested, verdicts, checkProof, checkRun } = setup({
      kind: 'launched',
      knownGood: ['known-good-1'],
      doNothing: 'do-nothing',
    } as unknown as Awaited<ReturnType<GateRunService['launch']>>);
    await engine.execute({ events: [requested] });
    expect(checkProof).not.toHaveBeenCalled();
    expect(checkRun).toHaveBeenCalledWith(SCOPE, VERSION, 'known-good-1');
    // The test engine may run the verdict step again after parallel reads.
    expect(verdicts.length).toBeGreaterThan(0);
    for (const verdict of verdicts)
      expect(verdict).toEqual({
        kind: 'ready',
        shortest: { runId: 'known-good-1', steps: 2 },
      });
  });
});
