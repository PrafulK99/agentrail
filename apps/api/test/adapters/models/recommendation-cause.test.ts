import { NonRetriableError } from 'inngest';
import { expect, it, vi } from 'vitest';

import { RecommendationsModelAccountRefusedError } from '../../../src/adapters/models/capability-truth.js';
import { createRecommendationCauseModel } from '../../../src/adapters/models/recommendation-cause.js';
import { createNoopTelemetry } from '../../../src/observability/reporter.js';
import {
  ModelProviderError,
  type ModelClient,
  type ModelReply,
} from '../../../src/ports/model-client.js';

const question = {
  productName: 'PeerX',
  stage: 'choose',
  surface: 'website',
  whatHappened: 'picked_a_competitor',
  place: 'peerx.club',
  askText: 'Choosing between PeerX and CoFoundersLab for student builders.',
  choices: [{ product: 'cofounderslab.test', runs: 3 }],
  request: null,
  reply: null,
  quote:
    "I can verify CoFoundersLab as a fit, but I can't establish the current features of PeerX.",
};

function reply(text: string): ModelReply {
  return {
    text,
    model: 'claude-haiku-5-5',
    requestId: 'req_cause_fixture',
    usage: {
      inputTokens: 120,
      outputTokens: 25,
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
  const model = createRecommendationCauseModel(
    { provider: 'anthropic', ask },
    { error },
    { ...createNoopTelemetry(), captureException },
  );
  return { ask, error, captureException, model };
}

// Fails if the adapter drops triage/summary fields or fails to map abstention to null.
it('returns triage, classified cause, and summary and maps none to null', async () => {
  const { ask, model } = fixture();
  ask.mockResolvedValueOnce(
    reply(
      '{"isProductProblem":true,"cause":"wrong_or_stale_content","summary":null,"reason":"Could not verify features on site."}',
    ),
  );
  expect(await model.classify(question)).toEqual({
    isProductProblem: true,
    cause: 'wrong_or_stale_content',
    summary: null,
  });

  ask.mockResolvedValueOnce(
    reply(
      '{"isProductProblem":true,"cause":"none","summary":"POST api.latchkey.test/jobs returned 403 because the API key lacks the jobs:run scope.","reason":"Error clearly states missing scope."}',
    ),
  );
  expect(await model.classify(question)).toEqual({
    isProductProblem: true,
    cause: null,
    summary:
      'POST api.latchkey.test/jobs returned 403 because the API key lacks the jobs:run scope.',
  });

  ask.mockResolvedValueOnce(
    reply(
      '{"isProductProblem":false,"cause":"missing_surface","summary":"ignored","reason":"Background telemetry beacon."}',
    ),
  );
  expect(await model.classify(question)).toEqual({
    isProductProblem: false,
    cause: null,
    summary: null,
  });
});

// Fails if the retry check takes precedence over the account refusal.
it('stops the pass on an account refusal even when the status is retriable', async () => {
  const { ask, model } = fixture();
  const refusal = new ModelProviderError(
    'anthropic',
    true,
    'account spend limit reached',
    'req_cause_fixture',
    { status: 429, accountRefusal: 'credit' },
  );
  ask.mockRejectedValue(refusal);
  const result = model.classify(question);
  await expect(result).rejects.toBeInstanceOf(NonRetriableError);
  await expect(result).rejects.toBeInstanceOf(
    RecommendationsModelAccountRefusedError,
  );
  await expect(result).rejects.toMatchObject({ cause: refusal });
});

// Fails if the adapter turns a retriable provider error into an unresolved cause.
it.each([429, 529])(
  'rethrows a retriable HTTP %i for the pass to retry',
  async (status) => {
    const { ask, error, captureException, model } = fixture();
    const failure = new ModelProviderError(
      'anthropic',
      true,
      `HTTP ${status}`,
      'req_cause_fixture',
      { status },
    );
    ask.mockRejectedValue(failure);
    await expect(model.classify(question)).rejects.toBe(failure);
    expect(error).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  },
);

// Fails if a non-retriable failure escapes the adapter or loses its log or report.
it('logs and reports a non-retriable provider failure and leaves the cause unresolved', async () => {
  const { ask, error, captureException, model } = fixture();
  const failure = new ModelProviderError(
    'anthropic',
    false,
    'bad request',
    'req_cause_fixture',
    { status: 400 },
  );
  ask.mockRejectedValue(failure);
  expect(await model.classify(question)).toBeNull();
  expect(error).toHaveBeenCalledWith({ err: failure }, expect.any(String));
  expect(captureException).toHaveBeenCalledWith(failure, expect.any(Object));
});

// Fails if a malformed or out-of-enum reply escapes or drops providerRef.
it.each(['{', '{"cause":"human_only_wall","reason":"Out of enum."}'])(
  'reports an unusable answer (%s) as a provider failure',
  async (text) => {
    const { ask, error, captureException, model } = fixture();
    ask.mockResolvedValue(reply(text));
    expect(await model.classify(question)).toBeNull();
    const failure: unknown = error.mock.calls[0]?.[0].err;
    expect(failure).toBeInstanceOf(ModelProviderError);
    expect(failure).toMatchObject({
      retriable: false,
      providerRef: 'req_cause_fixture',
    });
    expect(captureException).toHaveBeenCalledWith(failure, expect.any(Object));
  },
);
