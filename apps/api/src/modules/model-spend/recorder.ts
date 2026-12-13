import { randomUUID } from 'node:crypto';

import type { DatabaseExecutor } from '@agentrail/db';

import {
  modelPriceOf,
  type ModelPrice,
} from '../../adapters/models-dev/model-prices.js';
import type { RecordModelCall } from '../../ports/model-spend.js';
import { pricesForCall } from './pricing.js';
import { recordModelSpend } from './repository.js';

/**
 * The recording decorator's writer (`adapters/models/recording-model.ts`):
 * one `model_spend` row per billed call, keyed by the provider's request id, so a call is counted once however often its
 * record is written. A provider that names no request id gets a fresh one.
 */
export function createModelCallRecorder(deps: {
  readonly database: DatabaseExecutor;
  readonly priceOf?: (
    provider: string,
    model: string,
  ) => ModelPrice | undefined;
  readonly now?: () => Date;
}): RecordModelCall {
  const priceOf = deps.priceOf ?? modelPriceOf;
  const now = deps.now ?? (() => new Date());
  return async (attribution, call) => {
    await recordModelSpend(deps.database, {
      attribution,
      callId:
        call.requestId === null
          ? randomUUID()
          : `${call.provider}:${call.requestId}`,
      provider: call.provider,
      model: call.model,
      occurredAt: now(),
      amount: {
        tokens: call.usage,
        prices: pricesForCall(priceOf(call.provider, call.model), call.usage),
      },
    });
  };
}
