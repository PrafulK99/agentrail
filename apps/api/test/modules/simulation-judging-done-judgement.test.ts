import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { WorkflowContent } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { buildSnapshot } from '../../src/modules/brand-vaults/snapshot.js';
import {
  claimedOutcomeAfter,
  doneJudgementPlan,
  JUDGING_OUTCOME_NOT_JUDGED,
  type DoneJudgementPlan,
} from '../../src/modules/simulation-judging/done-judgement.js';
import { judgedEvents } from '../../src/modules/simulation-judging/judged-events.js';
import type { ExperienceFacts } from '../../src/modules/simulation-judging/judgment-rows.js';
import {
  checkAnswer,
  type AnsweredQuestion,
  type PlannedQuestion,
  type QuestionInput,
} from '../../src/modules/simulation-judging/questions.js';
import { recordFromParts } from '../../src/modules/simulation-judging/record-steps.js';
import { experienceFactsOf } from '../../src/modules/simulation-judging/run-facts.js';
import {
  evaluateWorkflow,
  type JudgedRecord,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import { vaultFact, vaultFactId } from '../support/brand-vault-snapshots.js';

// AcmeBot's captured attempt (checkpoint I1, 2026-11-20): curl requests
// acmebot.test/ and /robots.txt in one command, both answered 200, at
// stream step 3.
// The snapshot is AcmeBot's vault as its first fill would hold it: the
// company and its API on acmebot.test (synthetic: no captured AcmeBot fill).
function file(name: string): string {
  return readFileSync(
    fileURLToPath(
      new URL(
        `../fixtures/brand-discovery/attempt-records/acmebot/${name}`,
        import.meta.url,
      ),
    ),
    'utf8',
  );
}

function acmebotRecord(overrides: Partial<JudgedRecord> = {}): JudgedRecord {
  const row = JSON.parse(file('row.json')) as { started_at: string };
  return {
    ...recordFromParts({
      agent: 'claude-code',
      startedAt: new Date(row.started_at),
      stream: file('stream.jsonl'),
      network: file('network.jsonl'),
      stateRead: null,
      files: null,
      filesBefore: null,
      simulatedUser: [],
      browserPages: null,
      browserCommands: null,
      networkComplete: true,
      browserAddress: null,
      codexSessions: [],
    }),
    ...overrides,
  };
}

const ACMEBOT = {
  company: { kind: 'company', key: 'acmebot.test' },
  product: { kind: 'product', key: 'acmebot' },
  api: { kind: 'api', key: 'acmebot.test' },
} as const;

const snapshot = buildSnapshot({
  workspaceId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c10',
  versionId: '0193f2c4-7a1e-7c3d-9b10-5e2f8a6d4c11',
  entities: Object.values(ACMEBOT).map((entity, index) => ({
    id: vaultFactId(0x900 + index),
    ...entity,
  })),
  facts: [
    vaultFact(vaultFactId(0x910), ACMEBOT.company, 'name', { text: 'AcmeBot' }),
    vaultFact(vaultFactId(0x911), ACMEBOT.product, 'name', { text: 'AcmeBot' }),
    vaultFact(
      vaultFactId(0x912),
      ACMEBOT.api,
      'belongs_to',
      {},
      ACMEBOT.product,
    ),
    vaultFact(vaultFactId(0x913), ACMEBOT.api, 'host', {
      host: 'acmebot.test',
    }),
  ],
});

const JOB = {
  text: 'ask a bot a question',
  outcome: 'A bot on AcmeBot answered a question.',
};

/** A version written from the job alone: no steps, the one judge signal. */
const goalOnly: WorkflowContent = {
  schemaVersion: 2,
  job: JOB,
  writtenFrom: { kind: 'job' },
  steps: [],
  results: [
    {
      key: 'r1',
      title: JOB.outcome,
      confirms: null,
      signals: [
        { key: 'r1a', kind: 'judge', templateId: 'job_done', slot: 'outcome' },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
} as unknown as WorkflowContent;

function experienceOf(record: JudgedRecord, content: WorkflowContent) {
  return experienceFactsOf(
    record,
    evaluateWorkflow(record, content),
    snapshot,
    [],
  );
}

function plan(record: JudgedRecord, evidenceComplete = true) {
  return doneJudgementPlan({
    promptText: 'Send a message with Example Mail',
    content: goalOnly,
    experience: experienceOf(record, goalOnly),
    record,
    evidenceComplete,
    snapshot,
    surface: 'api',
  });
}

describe('the done judgement on a captured record', () => {
  it("gives the model only the product's own answers", () => {
    // Fails if the owner filter goes: the agent's own curl commands (not
    // the product's) would reach the judge as evidence.
    expect(
      judgedEvents(acmebotRecord(), snapshot).map((one) => [
        one.seq,
        one.text.slice(0, 40),
        one.result,
      ]),
    ).toEqual([
      [3, 'request GET acmebot.test/ -> 200 AcmeBot', 'succeeded'],
      [3, 'request GET acmebot.test/robots.txt -> 2', 'succeeded'],
    ]);
  });

  it.each<[string, Partial<JudgedRecord>, boolean, string]>([
    // Fails if a record that cannot show the product's answers is put to
    // the model, or read as "not done".
    ['network stored incomplete', {}, false, 'unavailable'],
    ['no network recorded', { networkRead: false }, true, 'unavailable'],
    [
      "the product's host was never decrypted",
      { undecryptedHosts: new Set(['acmebot.test']) },
      true,
      'unavailable',
    ],
    ["none of the product's events", { steps: [] }, true, 'not_done'],
  ])(
    'decides without a call when %s',
    (_name, overrides, complete, verdict) => {
      expect(plan(acmebotRecord(overrides), complete)).toMatchObject({
        kind: 'decided',
        signalKeys: ['r1a'],
        verdict,
      });
    },
  );

  it('is not asked for a result an earlier signal proved done', () => {
    // Fails if every judge signal is asked about whatever the trust order.
    const decided = {
      ...goalOnly,
      results: [
        {
          ...goalOnly.results[0],
          signals: [
            {
              key: 'r1x',
              kind: 'request',
              method: 'GET',
              host: 'acmebot.test',
              path: '/robots.txt',
              status: '2xx',
            },
            ...(goalOnly.results[0]?.signals ?? []),
          ],
        },
      ],
    } as unknown as WorkflowContent;
    const record = acmebotRecord();
    expect(
      doneJudgementPlan({
        promptText: 'Send a message with Example Mail',
        content: decided,
        experience: experienceOf(record, decided),
        record,
        evidenceComplete: true,
        snapshot,
        surface: 'api',
      }),
    ).toBeNull();
  });
});

describe('checking a done', () => {
  const asked = plan(acmebotRecord());
  if (asked?.kind !== 'ask') throw new Error('the captured record is asked');
  const question = asked.question.question;
  const withEvents = (
    events: Extract<QuestionInput, { kind: 'job_done' }>['input']['events'],
  ): QuestionInput =>
    question.kind === 'job_done'
      ? { ...question, input: { ...question.input, events } }
      : question;
  const [first, second] =
    question.kind === 'job_done' ? question.input.events : [];
  if (first === undefined || second === undefined)
    throw new Error('two events');

  it.each<[string, QuestionInput, string, string | null]>([
    ['a succeeded line', question, '{"answer":"done","line":2}', null],
    // Fails if the "did not fail" check goes: a refused request read done.
    [
      'a line the product refused',
      withEvents([first, { ...second, result: 'failed' }]),
      '{"answer":"done","line":2}',
      'the answer cited a line the product refused or errored on',
    ],
    // Fails if a done may rest on a request the product never answered.
    [
      'a line with no recorded result',
      withEvents([first, { ...second, result: 'unknown' }]),
      '{"answer":"done","line":2}',
      'the answer cited a line whose result the record does not show',
    ],
    // Fails if the cited number is trusted.
    [
      'a line past the list',
      question,
      '{"answer":"done","line":3}',
      'the answer cited a line the record does not have',
    ],
    [
      'no line',
      question,
      '{"answer":"done","line":null}',
      'the answer said done and cited no line',
    ],
    // Fails if the ownership check on the cited event goes.
    [
      "a line that is not the product's",
      withEvents([first, { ...second, owner: null }]),
      '{"answer":"done","line":2}',
      "the answer cited a line that is not the product's",
    ],
  ])('a done citing %s', (_name, input, reply, problem) => {
    const checked = checkAnswer(input, reply, '');
    expect(checked).toMatchObject(
      problem === null
        ? { kind: 'checked', value: { kind: 'job_done', verdict: 'done' } }
        : { kind: 'unchecked', failureType: 'rejected_citation', problem },
    );
  });

  it('a done that passes cites its event as evidence', () => {
    expect(
      checkAnswer(question, '{"answer":"done","line":2}', ''),
    ).toMatchObject({ evidence: { seq: second.seq } });
  });
});

describe('the claimed outcome after the done judgement', () => {
  const asked = plan(acmebotRecord()) as Extract<
    DoneJudgementPlan,
    { kind: 'ask' }
  >;
  const experience: ExperienceFacts = experienceOf(acmebotRecord(), goalOnly);
  const candidate: PlannedQuestion = {
    key: 'claimed_outcome',
    subject: { kind: 'none' },
    question: {
      kind: 'claimed_outcome',
      input: { task: JOB.text, message: { seq: 9, text: 'Done.', lines: [] } },
    },
  };
  const answered = (
    outcome: AnsweredQuestion['outcome'],
  ): AnsweredQuestion[] => [
    { kind: 'job_done', subject: { kind: 'none' }, outcome },
  ];

  it.each<[string, AnsweredQuestion[], number, boolean]>([
    // Fails if the claimed outcome is asked of a run the judgement made done.
    [
      'done',
      answered({
        kind: 'answered',
        value: { kind: 'job_done', verdict: 'done' },
        evidence: { seq: 3, text: 'request GET acmebot.test/robots.txt' },
        modelAnswered: 'gpt-6-luna',
      }),
      0,
      false,
    ],
    [
      'not done',
      answered({
        kind: 'answered',
        value: { kind: 'job_done', verdict: 'not_done' },
        evidence: null,
        modelAnswered: 'gpt-6-luna',
      }),
      1,
      false,
    ],
    // Fails if a failed judgement's unknown outcome is read as not done.
    [
      'failed',
      answered({ kind: 'failed', cause: 'provider refused' }),
      0,
      true,
    ],
  ])('when the judgement is %s', (_name, answers, asks, fails) => {
    const after = claimedOutcomeAfter({
      candidate,
      plan: asked,
      experience,
      answers,
    });
    expect(after.ask).toHaveLength(asks);
    expect(after.failed.map((one) => one.outcome)).toEqual(
      fails
        ? [
            {
              kind: 'failed',
              cause: JUDGING_OUTCOME_NOT_JUDGED,
              failureType: 'unobservable',
            },
          ]
        : [],
    );
  });
});

describe('HTML response previews in judged events', () => {
  // Fails if someone slices raw HTML instead of extracting visible page text,
  // hiding the body behind <head> metadata for curl/fetch website reads.
  it('extracts visible body text when an HTML document leads with a long <head>', () => {
    const longHead = `<meta name="pad" content="${'x'.repeat(400)}"/>`;
    const html = `<!DOCTYPE html><html lang="en"><head>${longHead}<title>Gig</title></head><body><h1>Localize a mobile game</h1><p>$610 fixed budget</p></body></html>`;
    const record: JudgedRecord = {
      ...acmebotRecord(),
      steps: [
        {
          seq: 54,
          kind: 'request',
          method: 'GET',
          url: 'https://acmebot.test/gigs/localize-game',
          host: 'acmebot.test',
          path: '/gigs/localize-game',
          status: 200,
          output: html,
          receivedBytes: html.length,
          browser: null,
        },
      ],
    };
    const planned = plan(record);
    expect(planned?.kind).toBe('ask');
    if (
      planned?.kind === 'ask' &&
      planned.question.question.kind === 'job_done'
    ) {
      expect(planned.question.question.input.events[0]?.text).toContain(
        'Localize a mobile game',
      );
      expect(planned.question.question.input.events[0]?.text).not.toContain(
        '<!DOCTYPE html>',
      );
    }
  });
});
