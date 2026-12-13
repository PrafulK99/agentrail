import type {
  BrandVaultModel,
  BrandVaultModels,
} from '../../ports/brand-vault-model.js';
import {
  ModelProviderError,
  type ModelProvider,
  type ModelUsage,
} from '../../ports/model-client.js';
import type {
  RecordModelCall,
  SpendAttribution,
} from '../../ports/model-spend.js';
import type {
  SetupGenerationModel,
  SetupGenerationModels,
} from '../../ports/setup-generation.js';

/**
 * The recording decorator: the one place a model call's spend is written.
 * Any model whose replies carry the provider's usage -- the router's clients,
 * the Brand Vault's and generation's adapters -- is wrapped once for the
 * work it is asked for, and every answer it bills is recorded against that
 * work before the reply is handed back: a usable answer from its reply, an
 * unusable one (a refusal, a cut-off) from `ModelProviderError.answered`.
 * Callers of a wrapped model only ask: none records, so none can forget to.
 *
 * A failed write throws, as the call's own failure would: the step (or the
 * request) is asked again, which is a second billed call with its own id.
 */
export interface SpendRecorder {
  readonly record: RecordModelCall;
  readonly attribution: SpendAttribution;
}

/**
 * Writing the spend of a billed answer the provider could not give failed:
 * its cause holds both the write's failure and the provider's, so neither
 * is lost.
 */
export class ModelSpendWriteError extends Error {
  override readonly name = 'ModelSpendWriteError';
}

/** What a reply has to carry for its spend to be recorded. */
interface BilledReply {
  readonly model: string;
  readonly requestId: string | null;
  readonly usage?: ModelUsage | null;
}

/** `ask`, recording each answer the provider billed. */
export function recordingAsk<Question, Reply extends BilledReply>(
  ask: (question: Question) => Promise<Reply>,
  provider: ModelProvider,
  spend: SpendRecorder,
): (question: Question) => Promise<Reply> {
  return async (question) => {
    let reply: Reply;
    try {
      reply = await ask(question);
    } catch (error: unknown) {
      if (error instanceof ModelProviderError && error.answered !== null)
        await spend
          .record(spend.attribution, { ...error.answered, provider })
          .catch((writeFailure: unknown) => {
            throw new ModelSpendWriteError(
              `Recording the spend of an answer ${provider} could not give failed`,
              { cause: new AggregateError([writeFailure, error]) },
            );
          });
      throw error;
    }
    // A response that names no usage (OpenAI's envelope may leave it out)
    // has nothing to record.
    if (reply.usage)
      await spend.record(spend.attribution, {
        model: reply.model,
        requestId: reply.requestId,
        usage: reply.usage,
        provider,
      });
    return reply;
  };
}

function recordedBrandVaultModel(
  model: BrandVaultModel,
  spend: SpendRecorder,
): BrandVaultModel {
  return {
    provider: model.provider,
    ask: recordingAsk((question) => model.ask(question), model.provider, spend),
  };
}

/** Every Brand Vault question's adapter, recording against one unit of work. */
export function recordedBrandVaultModels(
  models: BrandVaultModels,
  spend: SpendRecorder,
): BrandVaultModels {
  return {
    profile: recordedBrandVaultModel(models.profile, spend),
    siteReader: {
      ...models.siteReader,
      model: recordedBrandVaultModel(models.siteReader.model, spend),
    },
    jobLister: {
      ...models.jobLister,
      model: recordedBrandVaultModel(models.jobLister.model, spend),
    },
    steps: recordedBrandVaultModel(models.steps, spend),
    resolve: recordedBrandVaultModel(models.resolve, spend),
    extraction: recordedBrandVaultModel(models.extraction, spend),
  };
}

/** Generation's adapters, recording against one unit of work. */
export function recordedSetupGenerationModels(
  models: SetupGenerationModels,
  spend: SpendRecorder,
): SetupGenerationModels {
  return {
    drafting: recordedSetupGenerationModel(models.drafting, spend),
    scenario: recordedSetupGenerationModel(models.scenario, spend),
    askCheck: recordedSetupGenerationModel(models.askCheck, spend),
  };
}

/** A generation question's adapter, recording against one unit of work. */
export function recordedSetupGenerationModel(
  model: SetupGenerationModel,
  spend: SpendRecorder,
): SetupGenerationModel {
  return {
    provider: model.provider,
    ask: recordingAsk((question) => model.ask(question), model.provider, spend),
  };
}
