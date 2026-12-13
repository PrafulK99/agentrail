import { ZodError } from 'zod';

import type {
  RecommendationCauseModel,
  RecommendationCauseResult,
} from '../../modules/recommendations/cause.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';
import {
  ModelProviderError,
  type ModelClient,
  type ModelReply,
} from '../../ports/model-client.js';
import {
  recommendationCauseAnswerSchema,
  recommendationCausePrompt,
} from '../../prompts/recommendations/cause.js';
import { RecommendationsModelAccountRefusedError } from './capability-truth.js';

function readCause(
  provider: ModelClient['provider'],
  reply: ModelReply,
): RecommendationCauseResult {
  try {
    const parsed = recommendationCauseAnswerSchema.parse(
      JSON.parse(reply.text),
    );
    const trimmedSummary = parsed.summary?.trim() ?? '';
    return {
      isProductProblem: parsed.isProductProblem,
      cause:
        !parsed.isProductProblem || parsed.cause === 'none'
          ? null
          : parsed.cause,
      summary:
        parsed.isProductProblem && trimmedSummary.length > 0
          ? trimmedSummary
          : null,
    };
  } catch (err) {
    if (!(err instanceof SyntaxError || err instanceof ZodError)) throw err;
    throw new ModelProviderError(
      provider,
      false,
      'the answer did not have the expected shape',
      reply.requestId,
      { cause: err },
    );
  }
}

export function createRecommendationCauseModel(
  client: ModelClient,
  logger: { error(fields: { err: ModelProviderError }, message: string): void },
  telemetry: Telemetry,
): RecommendationCauseModel {
  return {
    async classify(question) {
      try {
        const reply = await client.ask(recommendationCausePrompt(question));
        return readCause(client.provider, reply);
      } catch (err) {
        if (!(err instanceof ModelProviderError)) throw err;
        if (err.accountRefusal !== null)
          throw new RecommendationsModelAccountRefusedError(
            'Classifying a recommendation cause failed because the provider refused the account',
            { cause: err },
          );
        if (err.retriable) throw err;
        logger.error({ err }, 'Classifying a recommendation cause failed');
        reportException(telemetry, err);
        return null;
      }
    },
  };
}
