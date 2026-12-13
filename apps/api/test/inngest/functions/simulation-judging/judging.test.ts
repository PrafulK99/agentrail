import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createSimulationJudgingFunction } from '../../../../src/inngest/functions/simulation-judging/judging.js';
import type {
  JudgingPlan,
  SimulationJudgingService,
  Written,
} from '../../../../src/modules/simulation-judging/judging-service.js';
import type { PlannedQuestion } from '../../../../src/modules/simulation-judging/questions.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';

const RUN = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
  runId: '019a0000-0000-7000-8000-0000000000c1',
};
const PASS_ID = '019a0000-0000-7000-8000-0000000000d1';

/** A plan with nothing to ask: what matters here is what happens around the write. */
function plan(kind: 'gate' | 'scenario'): JudgingPlan {
  return {
    passId: PASS_ID,
    kinds: [],
    run: {
      kind,
      workflowVersionId: null,
      testId: null,
      brandVaultVersionId: '019a0000-0000-7000-8000-0000000000e1',
      workspaceName: 'Mailer',
    },
    facts: {
      preference: {
        mentioned: [],
        discovered: [],
        discoveryAvailable: true,
        searchesBeforeAnswer: 0,
        pagesBeforeAnswer: 0,
      },
      steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
      servedEdits: [],
      experience: null,
    },
    recordComplete: true,
    questions: [],
    reasonAgainst: [],
    doneJudgement: null,
    claimedAfter: null,
  };
}

/** A service whose write records the order it was reached in. */
function service(
  kind: 'gate' | 'scenario',
  order: string[],
  runJudged: Written['runJudged'] = { ...RUN, passId: PASS_ID, testId: null },
) {
  const written: Written = { failures: [], runJudged, unlistedChosen: null };
  const judging: SimulationJudgingService = {
    start: () =>
      Promise.resolve({ kind: 'started', passId: PASS_ID, testId: null }),
    plan: () => Promise.resolve({ kind: 'planned', plan: plan(kind) }),
    ask: () => Promise.reject(new Error('nothing should be asked')),
    write: () => {
      order.push('write');
      return Promise.resolve(written);
    },
    fail: () => Promise.resolve(null),
  };
  return judging;
}

function judge(judging: SimulationJudgingService, order: string[]) {
  return new InngestTestEngine({
    function: createSimulationJudgingFunction(
      new Inngest({ id: 'judging-test', logger: pino({ enabled: false }) }),
      judging,
      createNoopTelemetry(),
    ),
  }).execute({
    events: [
      {
        name: 'simulation/run.judging-requested',
        data: { schemaVersion: 1, ...RUN, trigger: 'run_ended' },
      },
    ],
    steps: [
      {
        id: 'send-run-judged',
        handler: () => {
          order.push('send-run-judged');
          return { ids: ['01JRUNJUDGED'] };
        },
      },
      {
        id: 'send-test-run-settled',
        handler: () => ({ ids: ['01JRUNSETTLED'] }),
      },
    ],
  });
}

function sent(ctx: { step: { sendEvent: { mock: { calls: unknown[][] } } } }) {
  return ctx.step.sendEvent.mock.calls.map(
    (call) => call[1] as { name: string; data: unknown },
  );
}

describe('the judging job, around the write', () => {
  // Fails if someone sends run.judged from inside the write step or before
  // it (a gate or Recommendations would read a pass not yet committed), or
  // sends it only for gate runs again: Recommendations reads every run's.
  it.each(['gate', 'scenario'] as const)(
    'a %s run sends run.judged after the write',
    async (kind) => {
      const order: string[] = [];
      const { ctx, result, error } = await judge(service(kind, order), order);
      expect(error).toBeUndefined();
      expect(result).toEqual({ kind: 'judged', questions: 0 });
      expect(order).toEqual(['write', 'send-run-judged']);
      expect(sent(ctx as never)).toEqual([
        {
          name: 'simulation-judging/run.judged',
          data: { ...RUN, passId: PASS_ID, testId: null },
        },
      ]);
    },
  );

  // Fails if someone sends run.judged for a pass whose attempt the run
  // replaced: a gate would read the run while its replacement still runs,
  // find no judgment, and stop with GatePendingError.
  it('a superseded pass sends nothing', async () => {
    const order: string[] = [];
    const { ctx, result, error } = await judge(
      service('gate', order, null),
      order,
    );
    expect(error).toBeUndefined();
    expect(result).toEqual({ kind: 'superseded' });
    expect(order).toEqual(['write']);
    expect(sent(ctx as never)).toEqual([]);
  });
});

describe('a test run that will never be judged', () => {
  const TEST_ID = '019a0000-0000-7000-8000-0000000000f1';
  // Fails if someone drops the settled event from judging's skip: a test
  // whose run ended on Argus's side would stay running, and Run test, Add
  // more runs and Recheck would be refused on its recommendation for good.
  it('tells its test it settled', async () => {
    const order: string[] = [];
    const judging: SimulationJudgingService = {
      ...service('scenario', order),
      start: () =>
        Promise.resolve({
          kind: 'skipped',
          reason: 'the run has not ended having started',
          settledTestId: TEST_ID,
        }),
    };
    const { ctx, error } = await judge(judging, order);
    expect(error).toBeUndefined();
    expect(sent(ctx as never)).toEqual([
      {
        name: 'simulation-tests/run.settled',
        data: { schemaVersion: 1, ...RUN, testId: TEST_ID },
      },
    ]);
  });
});

describe('the claimed outcome after the done judgement', () => {
  // A goal-only version (one result, the job_done judge signal r1a) and a
  // run with a final message: the done judgement is asked, and the claimed
  // outcome waits on it.
  const claimed: PlannedQuestion = {
    key: 'claimed_outcome',
    subject: { kind: 'none' },
    question: {
      kind: 'claimed_outcome',
      input: {
        task: 'apply to a gig',
        message: { seq: 9, text: 'Applied.', lines: [] },
      },
    },
  };
  const jobDone: PlannedQuestion = {
    key: 'job_done',
    subject: { kind: 'none' },
    question: {
      kind: 'job_done',
      input: {
        job: 'apply to a gig',
        outcome: 'An application to an open gig was accepted by JobBoard.',
        surface: 'the API',
        events: [
          {
            seq: 16,
            text: 'request POST jobboard.test/api/applications -> 201',
            result: 'succeeded',
            owner: { kind: 'workspace' },
          },
        ],
      },
    },
  };
  const withJudgement = (): JudgingPlan => {
    const base = plan('scenario');
    return {
      ...base,
      run: {
        ...base.run,
        workflowVersionId: '019a0000-0000-7000-8000-0000000000e2',
      },
      facts: {
        ...base.facts,
        experience: {
          surfaces: [],
          steps: [],
          signals: [
            {
              signalKey: 'r1a',
              verdict: 'unavailable',
              deciding: false,
              seq: null,
            },
          ],
          outcome: 'undetermined',
          neededPerson: [],
          firstErrors: [],
          stuck: [],
          failedSteps: [],
        },
      },
      questions: [jobDone],
      doneJudgement: {
        kind: 'ask',
        signalKeys: ['r1a'],
        results: [{ signals: [{ key: 'r1a' }] }],
        question: jobDone,
      },
      claimedAfter: claimed,
    };
  };
  const asking = (verdict: 'done' | 'not_done', order: string[]) => ({
    ...service('scenario', order),
    plan: () =>
      Promise.resolve({ kind: 'planned' as const, plan: withJudgement() }),
    ask: (_scope: unknown, question: PlannedQuestion) => {
      order.push(`ask:${question.key}`);
      return Promise.resolve(
        question.question.kind === 'job_done'
          ? {
              kind: 'answered' as const,
              value: { kind: 'job_done' as const, verdict },
              evidence:
                verdict === 'done'
                  ? {
                      seq: 16,
                      text: 'request POST jobboard.test/api/applications -> 201',
                    }
                  : null,
              modelAnswered: 'gpt-6-luna',
            }
          : {
              kind: 'answered' as const,
              value: {
                kind: 'claimed_outcome' as const,
                outcome: 'done' as const,
              },
              evidence: { seq: 9, text: 'Applied.' },
              modelAnswered: 'claude-haiku-5-5',
            },
      );
    },
  });

  // Fails if someone drops the claimed outcome's wait on the done judgement
  // (it would never be asked for these runs, or be asked of a run the
  // judgement made done), or asks it before the judgement's answer.
  it.each([
    ['not done', 'not_done', ['ask:job_done', 'ask:claimed_outcome', 'write']],
    ['done', 'done', ['ask:job_done', 'write']],
  ] as const)(
    'when the judgement says %s',
    async (_name, verdict, expected) => {
      const order: string[] = [];
      const { error } = await judge(asking(verdict, order), order);
      expect(error).toBeUndefined();
      expect(order.filter((one) => one !== 'send-run-judged')).toEqual(
        expected,
      );
    },
  );
});
