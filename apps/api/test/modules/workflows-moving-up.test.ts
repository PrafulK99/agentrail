import { describe, expect, it } from 'vitest';

import type { JudgedRunForMovingUp } from '../../src/modules/workflows/moving-up-repository.js';
import { movingUpOf } from '../../src/modules/workflows/moving-up-service.js';

// Labelled example: AcmeBot's "ask a bot a question" workflow, its goal-only
// version in use, and a scheduled run of it judged done for the first time.
const WORKFLOW = '019a0000-0000-7000-8000-0000000000a1';
const VERSION = '019a0000-0000-7000-8000-0000000000a2';
const due: JudgedRunForMovingUp = {
  runKind: 'scenario',
  testId: null,
  workflowId: WORKFLOW,
  versionId: VERSION,
  basis: 'goal_only',
  versionInUseId: VERSION,
  outcome: 'used_the_product',
  judgedBefore: false,
  doneBefore: false,
};

describe('moving up', () => {
  it('starts the writer on the first run judged done on a version not proven', () => {
    expect(movingUpOf(due)).toEqual({
      kind: 'due',
      workflowId: WORKFLOW,
      versionId: VERSION,
    });
  });

  // Fails if someone drops one of the conditions: a gate or test run, a
  // replaced version, a proven one, a run not done, a run judged again, or a
  // second done run would start the writer (and spend its one try).
  it.each<[string, Partial<JudgedRunForMovingUp>]>([
    ['the run has no workflow version', { versionId: null, workflowId: null }],
    [
      'its version is no longer the one in use',
      { versionInUseId: '019a0000-0000-7000-8000-0000000000a3' },
    ],
    ['its version is already proven', { basis: 'proven' }],
    ['it is a gate run', { runKind: 'gate' }],
    ['it is a test run', { testId: '019a0000-0000-7000-8000-0000000000a4' }],
    ['it was not judged done', { outcome: 'undetermined' }],
    ['it was judged before (a backfill)', { judgedBefore: true }],
    ['another run was judged done first', { doneBefore: true }],
  ])('is not due when %s', (_name, change) => {
    expect(movingUpOf({ ...due, ...change }).kind).toBe('not_due');
  });
});
