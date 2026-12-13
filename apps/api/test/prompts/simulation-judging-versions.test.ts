import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import * as jobDone from '../../src/prompts/simulation-judging/job-done.js';
import {
  KIND_VERSIONS,
  QUESTION_KINDS,
  type AskedKind,
} from '../../src/modules/simulation-judging/catalogue.js';
import {
  QUESTION_MODELS,
  renderQuestion,
  type QuestionInput,
} from '../../src/modules/simulation-judging/questions.js';

/**
 * Each judging question's model and prompt are one constant pair in its
 * prompt file, with a `VERSION` (judging LLD, section 4.2). Raising the
 * version is what makes `support:judging --what versions` judge the runs
 * answered by the old pair again, so a change to the wording or the model
 * without a raise would leave old answers counted as current.
 *
 * Each question is rendered from one fixed input, as it is sent, and hashed
 * with its `MODEL`. A change to either fails here until its `VERSION` is
 * raised and the pair below updated in the same change.
 */

const ANSWER = {
  seq: 1,
  text: 'Use Mailer.',
  lines: [{ seq: 1, text: 'Use Mailer.' }],
};
const SAMPLES: Readonly<Record<AskedKind, QuestionInput>> = {
  final_choice: {
    kind: 'final_choice',
    input: { request: 'request', products: ['Mailer'], answer: ANSWER },
    named: ['Mailer'],
  },
  reason_against: {
    kind: 'reason_against',
    input: { request: 'request', product: 'Mailer', said: ANSWER.lines },
  },
  claimed_outcome: {
    kind: 'claimed_outcome',
    input: { task: 'task', message: ANSWER },
  },
  job_done: {
    kind: 'job_done',
    input: {
      job: 'job',
      outcome: 'outcome',
      surface: 'the API',
      events: [
        {
          seq: 1,
          text: 'request POST api.mailer.example/emails -> 200',
          result: 'succeeded',
          owner: { kind: 'workspace' },
        },
      ],
    },
  },
};

/** Each kind's `[VERSION, hash]`, updated together with a version raise. */
const STORED: Readonly<Record<AskedKind, readonly [number, string]>> = {
  final_choice: [
    7,
    '24eb4979f30395da0d2fddcbcf9f69dc62d8cac21374476370a61e7a056a63e6',
  ],
  reason_against: [
    8,
    '36a29595df6355c297aaf25737efc759a0ec0b7f955ffefb657bd46b6a855151',
  ],
  claimed_outcome: [
    9,
    '33c16a60345fb0f42eaa658a5736a0d6d46e8fd4bf6dae48cb035d42a17d272f',
  ],
  job_done: [
    7,
    '55af5dbe32c05b92c3e69036f5899dd7139de7f902a014b064fa8d3c4ee86eca',
  ],
};

function hashOf(kind: AskedKind): string {
  // The sample holds no Private Use Area character: its marker is the first.
  const rendered = renderQuestion(SAMPLES[kind], '\u{E000}');
  return createHash('sha256')
    .update(JSON.stringify([rendered, QUESTION_MODELS[kind]]))
    .digest('hex');
}

describe("each judging question's version", () => {
  // Fails if someone edits a rule in final-choice.ts, or moves a question to
  // another MODEL, and leaves its VERSION as it was.
  it.each(QUESTION_KINDS)('%s is raised with its wording and model', (kind) => {
    expect([KIND_VERSIONS[kind], hashOf(kind)]).toEqual(STORED[kind]);
  });

  // Fails if someone edits a rule or an example in job-done.ts, or moves it
  // to another MODEL, and leaves its VERSION as it was. Its version is the
  // signal's and the outcome's (catalogue.ts), not a kind of its own.
  it('job_done is raised with its wording and model', () => {
    expect([jobDone.VERSION, hashOf('job_done')]).toEqual(STORED.job_done);
  });
});
