import { describe, expect, it } from 'vitest';

import {
  ModelSpendWriteError,
  recordingAsk,
} from '../../../src/adapters/models/recording-model.js';
import { ModelProviderError } from '../../../src/ports/model-client.js';
import {
  spendFor,
  type RecordedCall,
  type SpendAttribution,
} from '../../../src/ports/model-spend.js';

const SCOPE = {
  orgId: '019a0000-0000-7000-8000-0000000000a1',
  workspaceId: '019a0000-0000-7000-8000-0000000000b1',
};
const USAGE = {
  inputTokens: 200,
  outputTokens: 40,
  cacheReadTokens: 1_000,
  cacheWriteTokens: 0,
};

function recorder() {
  const recorded: [SpendAttribution, RecordedCall][] = [];
  return {
    recorded,
    spend: {
      attribution: spendFor.generation(SCOPE),
      record: (attribution: SpendAttribution, call: RecordedCall) => {
        recorded.push([attribution, call]);
        return Promise.resolve();
      },
    },
  };
}

describe('the recording decorator', () => {
  // Fails if someone records an answer against anything but the work the
  // model was wrapped for.
  it('records a billed answer against its work, then hands the reply back', async () => {
    const { recorded, spend } = recorder();
    const reply = { model: 'gpt-6-luna', requestId: 'req_1', usage: USAGE };
    const ask = recordingAsk(() => Promise.resolve(reply), 'azure', spend);

    expect(await ask('question')).toBe(reply);
    expect(recorded).toEqual([
      [
        spendFor.generation(SCOPE),
        {
          model: 'gpt-6-luna',
          requestId: 'req_1',
          usage: USAGE,
          provider: 'azure',
        },
      ],
    ]);
  });

  // Fails if someone stops recording an answer the provider billed but the
  // client could not use (a refusal, a cut-off), records a failure that
  // billed nothing (a rate limit), or swallows either failure.
  it('records an unusable billed answer, never an unbilled failure, and throws both', async () => {
    const { recorded, spend } = recorder();
    const refused = new ModelProviderError(
      'azure',
      false,
      'the model declined to answer',
      'req_2',
      { answered: { model: 'gpt-6-luna', requestId: 'req_2', usage: USAGE } },
    );
    const limited = new ModelProviderError('azure', true, 'answered 429', null);

    await expect(
      recordingAsk(() => Promise.reject(refused), 'azure', spend)('question'),
    ).rejects.toBe(refused);
    await expect(
      recordingAsk(() => Promise.reject(limited), 'azure', spend)('question'),
    ).rejects.toBe(limited);
    expect(recorded).toEqual([
      [
        spendFor.generation(SCOPE),
        {
          model: 'gpt-6-luna',
          requestId: 'req_2',
          usage: USAGE,
          provider: 'azure',
        },
      ],
    ]);
  });

  // Fails if someone stops waiting for the spend write, or lets its failure
  // pass: a step whose spend was not written must fail and be asked again,
  // and a refused answer's own failure must not be lost with it.
  it("fails the call when the spend write fails, keeping the provider's failure", async () => {
    const writeFailure = new Error('the database refused the insert');
    const spend = {
      attribution: spendFor.generation(SCOPE),
      record: () => Promise.reject(writeFailure),
    };
    const reply = { model: 'gpt-6-luna', requestId: 'req_1', usage: USAGE };
    const refused = new ModelProviderError(
      'azure',
      false,
      'the model declined to answer',
      'req_2',
      { answered: { model: 'gpt-6-luna', requestId: 'req_2', usage: USAGE } },
    );

    await expect(
      recordingAsk(() => Promise.resolve(reply), 'azure', spend)('question'),
    ).rejects.toBe(writeFailure);
    const failure: unknown = await recordingAsk(
      () => Promise.reject(refused),
      'azure',
      spend,
    )('question').catch((thrown: unknown) => thrown);
    expect(failure).toBeInstanceOf(ModelSpendWriteError);
    expect(((failure as Error).cause as AggregateError).errors).toEqual([
      writeFailure,
      refused,
    ]);
  });
});
