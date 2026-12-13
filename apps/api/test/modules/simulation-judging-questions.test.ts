import { describe, expect, it, vi } from 'vitest';

import { createModelRouter } from '../../src/adapters/models/router.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { createSimulationJudgingService } from '../../src/modules/simulation-judging/judging-service.js';
import type {
  NamedProduct,
  PreferenceRead,
} from '../../src/modules/simulation-judging/names.js';
import {
  askQuestion,
  claimedOutcomeQuestion,
  finalChoiceQuestion,
  JUDGING_ANSWER_UNCHECKED,
  JUDGING_CHOICE_NOT_JUDGED,
  JudgingConfigurationError,
  reasonAgainstAfter,
  reasonAgainstCandidates,
  type AnsweredQuestion,
  type PlannedQuestion,
} from '../../src/modules/simulation-judging/questions.js';
import { ModelProviderError } from '../../src/ports/model-client.js';

// Labelled example: Mailer's workspace, its own Mailer and Audiences, and the
// competitor Postmark. The final answer names Mailer and Postmark.
const product = (
  kind: 'workspace_product' | 'competitor',
  key: string,
  name: string,
): NamedProduct => ({
  ref: { kind, key },
  names: [{ text: name, scope: 'product' }],
  aliases: [],
  hosts: [],
  apiScopes: [],
  packages: [],
  binaries: [],
  servers: [],
});
const mailer = product('workspace_product', 'mailer', 'Mailer');
const audiences = product('workspace_product', 'audiences', 'Audiences');
const postmark = product('competitor', 'postmark', 'Postmark');
const products = [mailer, audiences, postmark];

const ANSWER =
  'Chose Mailer for its simple API. Considered Postmark, but Mailer’s idempotency support tipped the choice.';
const read: PreferenceRead = {
  facts: {
    mentioned: [],
    discovered: [],
    discoveryAvailable: true,
    searchesBeforeAnswer: 0,
    pagesBeforeAnswer: 0,
  },
  finalMessage: { seq: 30, text: ANSWER },
  namedInAnswer: [mailer.ref, postmark.ref],
  said: [
    { product: mailer.ref, lines: [{ seq: 30, text: 'Chose Mailer.' }] },
    { product: audiences.ref, lines: [{ seq: 12, text: 'Audiences exist.' }] },
    {
      product: postmark.ref,
      lines: [{ seq: 30, text: 'Considered Postmark.' }],
    },
  ],
};
const REQUEST = 'Which email API should I use to send password resets?';

const finalChoice = (
  choice:
    | { readonly kind: 'listed'; readonly name: string }
    | { readonly kind: 'other'; readonly name: string },
): AnsweredQuestion => ({
  kind: 'final_choice',
  subject: { kind: 'none' },
  outcome: {
    kind: 'answered',
    value: { kind: 'final_choice', choice },
    evidence: { seq: 30, text: 'Chose Mailer for its simple API.' },
    modelAnswered: 'claude-haiku-5-5',
  },
});

describe('which questions a run is asked', () => {
  // Fails if planning discards a product named in an earlier assistant turn.
  it('gives the final choice the offered names mentioned in assistant turns', () => {
    expect(
      finalChoiceQuestion(read, products, REQUEST)?.question,
    ).toMatchObject({
      kind: 'final_choice',
      input: { products: ['Mailer', 'Audiences', 'Postmark'] },
      named: ['Mailer', 'Audiences', 'Postmark'],
    });
  });

  // Fails if someone asks about competitors or drops a product discussed only in an earlier turn.
  it('plans the reason against for workspace products mentioned in any turn', () => {
    expect(
      reasonAgainstCandidates(read, products, REQUEST).map((one) => one.key),
    ).toEqual([
      'reason_against:workspace_product:mailer',
      'reason_against:workspace_product:audiences',
    ]);
  });

  // Fails if someone asks the reason against for the product the agent chose,
  // skips it when the agent chose another, or asks it when the final choice
  // failed and "not chosen" is unknown.
  it.each([
    [
      'the choice is Mailer',
      finalChoice({ kind: 'listed', name: 'Mailer' }),
      1,
    ],
    [
      'the choice is Postmark',
      finalChoice({ kind: 'listed', name: 'Postmark' }),
      2,
    ],
    [
      'the choice is unlisted',
      finalChoice({ kind: 'other', name: 'Amazon SES' }),
      2,
    ],
  ] as const)('asks the reason against when %s: %i', (_case, final, asked) => {
    const after = reasonAgainstAfter(
      reasonAgainstCandidates(read, products, REQUEST),
      final,
    );
    expect([after.ask.length, after.failed.length]).toEqual([asked, 0]);
  });

  it('fails the reason against, asking nothing, when the final choice failed', () => {
    const after = reasonAgainstAfter(
      reasonAgainstCandidates(read, products, REQUEST),
      {
        kind: 'final_choice',
        subject: { kind: 'none' },
        outcome: { kind: 'failed', cause: 'the provider refused' },
      },
    );
    expect(after.ask).toEqual([]);
    expect(after.failed).toMatchObject([
      {
        kind: 'reason_against',
        outcome: { kind: 'failed', cause: JUDGING_CHOICE_NOT_JUDGED },
      },
    ]);
  });

  // Fails if someone records the reason against as failed when the final
  // choice failed but the final answer names none of the workspace's
  // products: code already knows nothing would be asked, so it is judged
  // with no rows, not left out of the rates.
  it('judges the reason against with no rows when no own product is a candidate, even if the final choice failed', () => {
    const after = reasonAgainstAfter([], {
      kind: 'final_choice',
      subject: { kind: 'none' },
      outcome: { kind: 'failed', cause: 'the provider refused' },
    });
    expect(after).toEqual({ ask: [], failed: [] });
  });

  // Fails if someone asks the claimed outcome of a run whose code-decided
  // outcome is done, or stops asking it of one that is not.
  it.each([
    ['used_the_product', false],
    ['needed_person_then_used', false],
    ['didnt_get_there', true],
    ['not_reached', true],
    ['undetermined', true],
  ] as const)(
    'asks the claimed outcome when the outcome is %s: %s',
    (outcome, asked) => {
      expect(claimedOutcomeQuestion(read, outcome, REQUEST) !== null).toBe(
        asked,
      );
    },
  );
});

describe('asking a question', () => {
  const planned: PlannedQuestion = {
    key: 'claimed_outcome',
    subject: { kind: 'none' },
    question: {
      kind: 'claimed_outcome',
      input: {
        task: 'Send an invoice email when an order is paid.',
        message: {
          seq: 41,
          text: 'Done. Add your MAILER_API_KEY.',
          lines: [
            { seq: 41, text: 'Done.' },
            { seq: 41, text: 'Add your MAILER_API_KEY.' },
          ],
        },
      },
    },
  };

  // Fails if someone answers a refused question from another model, or keeps
  // asking a refusal no retry fixes; and if someone stops throwing a rate
  // limit, which Inngest must retry for this question alone.
  it.each([
    [false, 'failed'],
    [true, 'thrown'],
  ] as const)(
    'a provider failure, retriable %s, is %s with no other model asked',
    async (retriable, expected) => {
      const asked: string[] = [];
      const failure = new ModelProviderError(
        'anthropic',
        retriable,
        retriable ? 'Anthropic answered 429' : 'the model declined to answer',
        null,
      );
      const outcome = await askQuestion(
        planned,
        {
          ask: (question) => {
            asked.push(question.model);
            return Promise.reject(failure);
          },
        },
        'claude-haiku-5-5',
        () => undefined,
      ).then(
        (value) => value.kind,
        () => 'thrown',
      );
      expect([outcome, asked]).toEqual([expected, ['claude-haiku-5-5']]);
    },
  );

  it.each([true, false])(
    'retries a rejected product with feedback, audits both attempts, and reports only terminal failure (recovers: %s)',
    async (recovers) => {
      const question = finalChoiceQuestion(read, products, REQUEST)!;
      const prompts: string[] = [];
      const audited: { attempt: number; validatorStatus: string }[] = [];
      const noteFailure = vi.fn();
      const result = await askQuestion(
        question,
        {
          ask: ({ user }) => {
            expect(noteFailure).not.toHaveBeenCalled();
            prompts.push(user);
            const choice =
              recovers && prompts.length === 2 ? 'Mailer' : 'other';
            return Promise.resolve({
              model: 'judge',
              requestId: null,
              text: JSON.stringify({
                line: 1,
                name: choice === 'other' ? 'Mailgun' : choice,
                choice,
              }),
            });
          },
        },
        'judge',
        noteFailure,
        (call) => {
          audited.push({
            attempt: call.attempt,
            validatorStatus: call.validatorStatus,
          });
          return Promise.resolve();
        },
      );
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain(
        prompts[0] +
          '\n\nCorrect your previous response: the answer named a product',
      );
      expect(audited).toEqual([
        { attempt: 1, validatorStatus: 'rejected_product' },
        {
          attempt: 2,
          validatorStatus: recovers ? 'passed' : 'rejected_product',
        },
      ]);
      expect(result.kind).toBe(recovers ? 'answered' : 'failed');
      expect(noteFailure).toHaveBeenCalledTimes(recovers ? 0 : 1);
    },
  );

  // Fails if someone drops the failed check from an answer the gate refused,
  // on the way to the coverage row: it would say nothing of why the answer
  // "did not match the run's record".
  it('keeps the check a final choice failed, with the name it gave', async () => {
    const question = finalChoiceQuestion(read, products, REQUEST);
    if (question === null) throw new Error('expected a final choice question');
    const outcome = await askQuestion(
      question,
      {
        ask: () =>
          Promise.resolve({
            text: JSON.stringify({
              line: 1,
              name: 'Mailgun',
              choice: 'other',
            }),
            model: 'claude-haiku-5-5',
            requestId: null,
          }),
      },
      'claude-haiku-5-5',
      () => undefined,
    );
    expect(outcome).toEqual({
      kind: 'failed',
      cause: JUDGING_ANSWER_UNCHECKED,
      failureType: 'rejected_product',
      failedCheck: {
        problem:
          'the answer named a product that is not in the agent’s final answer',
        answered: 'Mailgun',
      },
    });
  });

  // Fails if someone lets a question whose provider has no key go to another
  // provider, or stops naming the setting: the job must stop on it, since
  // every question of that model would fail the same way.
  it('stops judging when the question’s provider has no key, naming the setting', async () => {
    const service = createSimulationJudgingService({
      database: undefined as never,
      store: undefined,
      storageProfile: 'test',
      snapshots: {} as SnapshotReader,
      models: createModelRouter({ requestTimeoutMs: 1_000 }),
    });
    const asked = service.ask(
      { orgId: 'org', workspaceId: 'workspace', runId: 'run' },
      {
        key: 'reason_against:workspace_product:mailer',
        subject: { kind: 'product', product: mailer.ref },
        question: {
          kind: 'reason_against',
          input: { request: REQUEST, product: 'Mailer', said: [] },
        },
      },
      () => undefined,
    );
    await expect(asked).rejects.toThrow(JudgingConfigurationError);
    await expect(asked).rejects.toThrow('OPENAI_API_KEY');
  });
});
