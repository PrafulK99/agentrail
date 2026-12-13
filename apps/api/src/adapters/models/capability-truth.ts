import { NonRetriableError } from 'inngest';
import { ZodError } from 'zod';

import type { CapabilityTruthModel } from '../../modules/recommendations/truth.js';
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
  capabilityTruthAnswerSchema,
  capabilityTruthPrompt,
} from '../../prompts/recommendations/capability-truth.js';

export class RecommendationsModelAccountRefusedError extends NonRetriableError {
  override readonly name = 'RecommendationsModelAccountRefusedError';
}

function readCapabilityKey(
  provider: ModelClient['provider'],
  reply: ModelReply,
): string {
  try {
    return capabilityTruthAnswerSchema.parse(JSON.parse(reply.text))
      .capability_key;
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

export function createCapabilityTruthModel(
  client: ModelClient,
  logger: { error(fields: { err: ModelProviderError }, message: string): void },
  telemetry: Telemetry,
): CapabilityTruthModel {
  return {
    async match(question) {
      try {
        const reply = await client.ask(capabilityTruthPrompt(question));
        return { capabilityKey: readCapabilityKey(client.provider, reply) };
      } catch (err) {
        if (!(err instanceof ModelProviderError)) throw err;
        if (err.accountRefusal !== null)
          throw new RecommendationsModelAccountRefusedError(
            'Checking a recommendations capability failed because the provider refused the account',
            { cause: err },
          );
        if (err.retriable) throw err;
        logger.error({ err }, 'Checking a recommendations capability failed');
        reportException(telemetry, err);
        return null;
      }
    },
  };
}
