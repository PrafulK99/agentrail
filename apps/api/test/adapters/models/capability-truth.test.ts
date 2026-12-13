import { NonRetriableError } from 'inngest';
import { expect, it, vi } from 'vitest';

import {
  createCapabilityTruthModel,
  RecommendationsModelAccountRefusedError,
} from '../../../src/adapters/models/capability-truth.js';
import { createNoopTelemetry } from '../../../src/observability/reporter.js';
import {
  ModelProviderError,
  type ModelClient,
  type ModelReply,
} from '../../../src/ports/model-client.js';

const question = {
  askText: 'Send an invoice email from our Node backend.',
  productName: 'Mailer',
  capabilities: [
    { key: 'send-email', job: 'Send transactional email', commonUses: [] },
  ],
};

function reply(text: string): ModelReply {
  return {
    text,
    model: 'claude-haiku-5-5',
    requestId: 'req_fixture',
    usage: {
      inputTokens: 30,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  };
}

function fixture() {
  const ask = vi.fn<ModelClient['ask']>();
  const error =
    vi.fn<(fields: { err: ModelProviderError }, message: string) => void>();
  const captureException = vi.fn();
  const model = createCapabilityTruthModel(
    { provider: 'anthropic', ask },
    { error },
    { ...createNoopTelemetry(), captureException },
  );
  return { ask, error, captureException, model };
}

// Fails if the adapter drops the selected capability key when reading the reply.
it('returns the capability selected by the model', async () => {
  const { ask, model } = fixture();
  ask.mockResolvedValue(
    reply(
      '{"capability_key":"send-email","reason":"The job is sending email."}',
    ),
  );
  expect(await model.match(question)).toEqual({ capabilityKey: 'send-email' });
});

// Fails if the retry check takes precedence over the account refusal.
it('stops the pass on an account refusal even when the status is retriable', async () => {
  const { ask, model } = fixture();
  const refusal = new ModelProviderError(
    'anthropic',
    true,
    'account spend limit reached',
    'req_fixture',
    {
      status: 429,
      accountRefusal: 'credit',
    },
  );
  ask.mockRejectedValue(refusal);
  const result = model.match(question);
  await expect(result).rejects.toBeInstanceOf(NonRetriableError);
  await expect(result).rejects.toBeInstanceOf(
    RecommendationsModelAccountRefusedError,
  );
  await expect(result).rejects.toMatchObject({ cause: refusal });
});

// Fails if the adapter turns a retriable provider error into an unresolved match.
it.each([429, 529])(
  'rethrows a retriable HTTP %i for the pass to retry',
  async (status) => {
    const { ask, error, captureException, model } = fixture();
    const failure = new ModelProviderError(
      'anthropic',
      true,
      `HTTP ${status}`,
      'req_fixture',
      { status },
    );
    ask.mockRejectedValue(failure);
    await expect(model.match(question)).rejects.toBe(failure);
    expect(error).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  },
);

// Fails if a non-retriable failure escapes the adapter or loses its log or report.
it('logs and reports a non-retriable provider failure and leaves the match unresolved', async () => {
  const { ask, error, captureException, model } = fixture();
  const failure = new ModelProviderError(
    'anthropic',
    false,
    'bad request',
    'req_fixture',
    { status: 400 },
  );
  ask.mockRejectedValue(failure);
  expect(await model.match(question)).toBeNull();
  expect(error).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  expect(captureException).toHaveBeenCalledWith(failure, expect.any(Object));
});

// Fails if a bad reply escapes the adapter or loses the provider request id.
it.each(['{', '{"capability_key":42,"reason":"Invalid key."}'])(
  'reports an unusable answer (%s) as a provider failure',
  async (text) => {
    const { ask, error, captureException, model } = fixture();
    ask.mockResolvedValue(reply(text));
    expect(await model.match(question)).toBeNull();
    const failure: unknown = error.mock.calls[0]?.[0].err;
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect(failure).toMatchObject({
      retriable: false,
      providerRef: 'req_fixture',
    });
    expect(captureException).toHaveBeenCalledWith(failure, expect.any(Object));
  },
);

// Fails if the adapter converts a programming error into an unresolved match.
it('lets an unexpected error escape unchanged', async () => {
  const { ask, model } = fixture();
  const failure = new TypeError('Fixture programming error');
  ask.mockRejectedValue(failure);
  await expect(model.match(question)).rejects.toBe(failure);
});
