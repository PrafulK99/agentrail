import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { InvariantViolationError } from '../../src/errors/index.js';
import { kindsFor } from '../../src/modules/simulation-judging/catalogue.js';
import {
  JudgingChoiceContradictionError,
  judgmentRows,
  PRODUCT_STEPS_NOT_RECORDED,
  unlistedChosenOf,
  type AnsweredQuestion,
  type ExperienceFacts,
  type RunFacts,
} from '../../src/modules/simulation-judging/judgment-rows.js';
import type { NamedProduct } from '../../src/modules/simulation-judging/names.js';
import { JUDGING_ANSWER_UNCHECKED } from '../../src/modules/simulation-judging/questions.js';

// Mailer's send-email workflow: create an API key in the web app or by the
// API, send with POST /emails (directly, or through the SDK), and read the
// email back. Labelled example content, not a captured version.
const FACT = '0194a1d8-0000-7000-8000-000000000001';
const content: WorkflowContent = {
  // Version 1 content as the reader returns it.
  schemaVersion: 2,
  job: null,
  writtenFrom: null,
  steps: [
    {
      key: 's1',
      title: 'Create an API key',
      cites: [FACT],
      alternatives: [
        {
          key: 's1a',
          surface: 'web_app',
          match: {
            kind: 'browser',
            host: 'mailer.test',
            path: '/api-keys',
            action: 'click',
          },
        },
      ],
    },
    {
      key: 's2',
      title: 'Send an email',
      cites: [FACT],
      alternatives: [
        {
          key: 's2a',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
        {
          key: 's2b',
          surface: 'api_via_sdk',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
      ],
    },
  ],
  results: [
    {
      key: 'r1',
      title: 'The email was sent',
      confirms: 's2',
      signals: [
        {
          kind: 'state_read',
          key: 'r1a',
          request: { method: 'GET', host: 'api.mailer.test', path: '/emails' },
          assertions: [{ op: 'exists', path: '$.data[0].id' }],
        },
        {
          kind: 'request',
          key: 'r1b',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: '2xx',
        },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
};

const mailer: NamedProduct = {
  ref: { kind: 'workspace_product', key: 'mailer.test' },
  names: [{ text: 'Mailer', scope: 'product' }],
  aliases: [],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};
const postmark: NamedProduct = {
  ref: { kind: 'competitor', key: 'postmarkapp.test' },
  names: [{ text: 'Postmark', scope: 'product' }],
  aliases: [],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
};

const experience: ExperienceFacts = {
  surfaces: [{ surface: 'api_via_sdk', steps: 1, firstSeq: 23 }],
  steps: [
    { stepKey: 's1', reached: false },
    { stepKey: 's2', reached: true, alternativeKey: 's2b', seq: 23 },
  ],
  signals: [
    { signalKey: 'r1a', verdict: 'done', deciding: true, seq: 23 },
    { signalKey: 'r1b', verdict: 'done', deciding: false, seq: 23 },
  ],
  outcome: 'used_the_product',
  neededPerson: [],
  firstErrors: [
    {
      surface: 'api_via_sdk',
      seq: 19,
      recoveredInSteps: 2,
      status: 422,
      errorCode: 'validation_error',
    },
  ],
  stuck: [],
  failedSteps: [
    {
      seq: 19,
      surface: 'api_via_sdk',
      stepKey: 's2',
      status: 422,
      errorCode: 'validation_error',
      place: 'POST /emails',
      responseText: 'The `from` field is invalid.',
      failureKind: 'product_api_error',
      note: null,
    },
  ],
};

const facts: RunFacts = {
  preference: {
    mentioned: [{ product: mailer.ref, seq: 30, identifier: 'Mailer' }],
    discovered: [],
    discoveryAvailable: true,
    searchesBeforeAnswer: 1,
    pagesBeforeAnswer: 2,
  },
  steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
  servedEdits: [],
  experience,
};

const answered = (
  kind: AnsweredQuestion['kind'],
  subject: AnsweredQuestion['subject'],
  value: Extract<AnsweredQuestion['outcome'], { kind: 'answered' }>['value'],
): AnsweredQuestion => ({
  kind,
  subject,
  outcome: {
    kind: 'answered',
    value,
    evidence: { seq: 30, text: 'Mailer' },
    modelAnswered: 'claude-haiku-5-5',
  },
});

const rowsFor = (
  overrides: {
    facts?: RunFacts;
    content?: WorkflowContent;
    answers?: readonly AnsweredQuestion[];
  } = {},
) =>
  judgmentRows({
    kinds: kindsFor({ workflowVersionId: 'wfv_send_email_v2', testId: null }),
    facts: overrides.facts ?? facts,
    content: overrides.content ?? content,
    products: [mailer, postmark],
    answers: overrides.answers ?? [],
  });

const withExperience = (change: Partial<ExperienceFacts>): RunFacts => ({
  ...facts,
  experience: { ...experience, ...change },
});

describe('the rows a judging pass writes', () => {
  // Fails if someone stops checking keys against the run's workflow version,
  // so a row names a step, alternative or signal the version never had.
  it.each([
    [
      'a step the version does not have',
      withExperience({ steps: [{ stepKey: 's9', reached: false }] }),
    ],
    [
      "an alternative that is not the step's own",
      withExperience({
        steps: [
          { stepKey: 's2', reached: true, alternativeKey: 's1a', seq: 4 },
        ],
      }),
    ],
    [
      'a signal the version does not have',
      withExperience({
        signals: [
          { signalKey: 'r9', verdict: 'done', deciding: true, seq: null },
        ],
      }),
    ],
    [
      'a stuck point on a step the version does not have',
      withExperience({
        stuck: [
          {
            seq: 12,
            surface: 'web_app',
            stepKey: 's9',
            status: null,
            errorCode: null,
          },
        ],
      }),
    ],
  ])('refuses %s', (_case, changed) => {
    expect(() => rowsFor({ facts: changed })).toThrow(InvariantViolationError);
  });

  // Fails if someone stores the surface the record step had instead of the
  // matched alternative's, or keeps an alternative on a step not reached.
  it("stores a reached step with its alternative's surface", () => {
    const steps = rowsFor().dataPoints.filter(
      (one) => one.kind === 'step_reached',
    );
    expect(
      steps.map((one) => [
        one.subjectStepKey,
        one.flag,
        one.matchedAlternativeKey,
        one.subjectSurface,
      ]),
    ).toEqual([
      ['s1', false, null, null],
      ['s2', true, 's2b', 'api_via_sdk'],
    ]);
  });

  // Fails if someone stores a listed choice without finding it in the
  // vault, so a row names a product that is neither the workspace's nor a
  // competitor.
  it('fails the final choice when it names a product the vault does not hold', () => {
    const result = rowsFor({
      answers: [
        answered(
          'final_choice',
          { kind: 'none' },
          {
            kind: 'final_choice',
            choice: { kind: 'listed', name: 'Mailgun' },
          },
        ),
      ],
    });
    expect(result.coverage.find((one) => one.kind === 'final_choice')).toEqual(
      expect.objectContaining({ outcome: 'failed' }),
    );
    expect(result.dataPoints.some((one) => one.kind === 'final_choice')).toBe(
      false,
    );
    expect(result.failures).toEqual([
      expect.any(JudgingChoiceContradictionError),
    ]);
  });

  // Fails if someone drops the cited line's sites from the hand-off to the
  // Brand Vault: `citedHosts` is optional on every event, so a dropped
  // hand-off would read as "no site cited" and several same-named
  // competitors would get no credit (AgentCheck, prod 2026-11-21).
  it('hands the Brand Vault the sites an unlisted choice’s cited line names', () => {
    const result = rowsFor({
      answers: [
        {
          kind: 'final_choice',
          subject: { kind: 'none' },
          outcome: {
            kind: 'answered',
            value: {
              kind: 'final_choice',
              choice: { kind: 'other', name: 'AgentCheck' },
            },
            evidence: {
              seq: 30,
              text: 'I chose AgentCheck (https://agentcheck-dev.test) for this.',
            },
            modelAnswered: 'claude-haiku-5-5',
          },
        },
      ],
    });
    expect(
      unlistedChosenOf(result.dataPoints, {
        brandVaultVersionId: 'bvv_1',
        testId: null,
      }),
    ).toEqual({
      versionId: 'bvv_1',
      name: 'AgentCheck',
      citedHosts: ['agentcheck-dev.test'],
    });
  });

  // Fails if someone takes a failed step's place or kind from anywhere but
  // the code's failed step, losing the surface, workflow step and the
  // product's response, or drops where it failed, which Recommendations keys
  // a problem by.
  it("stores a failure kind with its step's surface, workflow step, response and kind", () => {
    const row = rowsFor().dataPoints.find((one) => one.kind === 'failure_kind');
    expect(row).toEqual(
      expect.objectContaining({
        subjectStepSeq: 19,
        subjectSurface: 'api_via_sdk',
        subjectStepKey: 's2',
        responseStatus: 422,
        errorCode: 'validation_error',
        subjectPlace: 'POST /emails',
        responseText: 'The `from` field is invalid.',
        failureKind: 'product_api_error',
        modelAnswered: null,
      }),
    );
  });

  // Fails if someone lets one failed question of a per-product kind leave
  // the kind judged, so a rate counts a run it only half knows.
  it('fails a per-product kind when one of its questions failed, keeping the answers it got', () => {
    const result = rowsFor({
      answers: [
        answered(
          'reason_against',
          { kind: 'product', product: mailer.ref },
          { kind: 'flag', flag: true },
        ),
        {
          kind: 'reason_against',
          subject: { kind: 'product', product: postmark.ref },
          outcome: {
            kind: 'failed',
            cause: 'This answer could not be evaluated.',
          },
        },
      ],
    });
    expect(
      result.coverage.find((one) => one.kind === 'reason_against'),
    ).toEqual(expect.objectContaining({ outcome: 'failed' }));
    expect(
      result.dataPoints.filter((one) => one.kind === 'reason_against'),
    ).toHaveLength(1);
  });

  // Fails if someone drops the failed check on the way to the coverage row,
  // so why an answer "did not match the run's record" reads only in Sentry.
  it("keeps the judge's failed check on the final choice's coverage", () => {
    const failedCheck = {
      problem:
        'the answer named a product that is not in the agent’s final answer',
      answered: 'Postmark',
    };
    const result = rowsFor({
      answers: [
        {
          kind: 'final_choice',
          subject: { kind: 'none' },
          outcome: {
            kind: 'failed',
            cause: 'This answer could not be evaluated.',
            failedCheck,
          },
        },
      ],
    });
    expect(result.coverage.find((one) => one.kind === 'final_choice')).toEqual(
      expect.objectContaining({
        outcome: 'failed',
        failedChecks: [failedCheck],
      }),
    );
  });

  // Fails if someone writes a run with no network record as judged with no
  // product steps: it would enter the heat map with zero steps and read as
  // not having read the docs, where its steps are unknown.
  it('leaves product steps unavailable when the run’s network was not recorded', () => {
    const result = rowsFor({
      facts: { ...facts, steps: { ...facts.steps, productSteps: null } },
    });
    for (const kind of ['product_step', 'product_touching_steps'] as const) {
      expect(result.coverage.find((one) => one.kind === kind)).toEqual(
        expect.objectContaining({
          outcome: 'failed',
          failureCause: PRODUCT_STEPS_NOT_RECORDED,
        }),
      );
      expect(result.dataPoints.filter((one) => one.kind === kind)).toEqual([]);
    }
  });
});

describe("the done judgement's rows", () => {
  // The same version with a judge signal as its one result's signal: what
  // the workflow writer writes when the event that shows it done is a page
  // action (workflows LLD, D8).
  const judgeContent: WorkflowContent = {
    ...content,
    results: [
      {
        key: 'r1',
        title: 'The email was sent',
        confirms: 's2',
        signals: [
          {
            kind: 'judge',
            key: 'r1a',
            templateId: 'job_done',
            slot: 'outcome',
          },
        ],
      },
    ],
  };
  const judgeFacts = withExperience({
    signals: [{ signalKey: 'r1a', verdict: 'done', deciding: true, seq: 23 }],
  });
  const rows = (outcome: AnsweredQuestion['outcome']) =>
    judgmentRows({
      kinds: kindsFor({ workflowVersionId: 'wfv_send_email_v2', testId: null }),
      facts: judgeFacts,
      content: judgeContent,
      products: [mailer, postmark],
      answers: [],
      doneJudgement: {
        signalKeys: ['r1a'],
        answer: { kind: 'job_done', subject: { kind: 'none' }, outcome },
      },
    });

  it('stores the model and the cited event on the judge signal row', () => {
    // Fails if the judge signal is written as code's: the row would not say
    // a model decided it, nor which event it rests on.
    const signal = rows({
      kind: 'answered',
      value: { kind: 'job_done', verdict: 'done' },
      evidence: { seq: 23, text: 'request POST api.mailer.test/emails -> 200' },
      modelAnswered: 'gpt-6-luna',
    }).dataPoints.find((row) => row.kind === 'signal');
    expect(signal).toMatchObject({
      signalVerdict: 'done',
      modelAnswered: 'gpt-6-luna',
      evidenceSeq: 23,
      evidenceText: 'request POST api.mailer.test/emails -> 200',
    });
  });

  it('fails the signal and the outcome when the judgement failed, and nothing else', () => {
    // Fails if a failed judgement is written as "cannot tell": a failure of
    // ours would read as an undetermined run and never be judged again.
    const written = rows({ kind: 'failed', cause: JUDGING_ANSWER_UNCHECKED });
    const coverage = new Map(
      written.coverage.map((row) => [row.kind, row.outcome]),
    );
    expect(coverage.get('signal')).toBe('failed');
    expect(coverage.get('outcome')).toBe('failed');
    expect(coverage.get('step_reached')).toBe('judged');
    expect(
      written.dataPoints.filter(
        (row) => row.kind === 'signal' || row.kind === 'outcome',
      ),
    ).toEqual([]);
  });
});
