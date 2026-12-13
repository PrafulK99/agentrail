import { describe, expect, it } from 'vitest';

import { brandVaultModelsOf, generationModelsOf } from '../src/app.js';
import { ModelProviderError } from '../src/ports/model-client.js';

/**
 * Which adapter each model question is asked through, decided once at
 * startup from the question's own model. Without a provider's settings, a
 * question whose model is asked of it is refused, naming the setting, so it
 * shows which questions went to which side; nothing here calls a provider.
 */

const question = {
  model: 'gpt-6-luna',
  system: 'You list the steps of a job.',
  user: 'Which steps does the job take?',
  schema: { type: 'object' },
};

async function refusal(ask: Promise<unknown>): Promise<unknown> {
  return ask.then(
    () => 'answered',
    (error: unknown) => error,
  );
}

describe('the model composition', () => {
  // Fails if someone wires a Brand Vault question to another provider's
  // adapter (Luna's steps or resolve to Anthropic, which has no such model,
  // or to Azure, which Core's baseline never names; a Sonnet or Haiku
  // question to OpenAI), or lets a question fall back to another provider
  // when its own provider's key is not set; or gives the site reader or job
  // lister an adapter or layout other than its configured route's
  // provider's.
  it("asks each Brand Vault question through its model's provider", async () => {
    const models = brandVaultModelsOf(
      'test-key',
      { requestTimeoutMs: 5_000 },
      {
        siteReader: { provider: 'anthropic', id: 'claude-haiku-5-5' },
        jobLister: { provider: 'openai', id: 'gpt-6-luna' },
      },
    );

    for (const openai of [
      models.steps,
      models.resolve,
      models.jobLister.model,
    ]) {
      const error = await refusal(openai.ask(question));
      expect(error).toBeInstanceOf(ModelProviderError);
      expect(error).toMatchObject({
        provider: 'openai',
        retriable: false,
        failure: 'OPENAI_API_KEY is not set',
      });
    }
    expect(models.siteReader).toEqual({
      model: models.profile,
      modelId: 'claude-haiku-5-5',
      layout: 'documents_first',
    });
    expect(models.jobLister).toMatchObject({
      modelId: 'gpt-6-luna',
      layout: 'developer_message',
    });
    expect(models.extraction).toBe(models.profile);
    expect(models.profile).not.toBe(models.steps);
  });

  // Fails if someone sends the workflow drafts (`WORKFLOW_MODEL`, Luna) to
  // Anthropic or Azure, or the scenario questions (SETUP_GENERATION_MODEL,
  // Anthropic's) to OpenAI.
  it("drafts workflows through OpenAI's own API, and scenarios through Anthropic", async () => {
    const models = generationModelsOf(
      {
        apiKey: 'test-key',
        maxTokens: 16_000,
        model: { provider: 'anthropic', id: 'claude-opus-5' },
        askCheckModel: { provider: 'openai', id: 'gpt-6-luna' },
      },
      {
        requestTimeoutMs: 5_000,
        azureOpenAiBaseUrl: 'https://agentrail.openai.azure.test/openai/v1/',
        azureOpenAiApiKey: 'azure-key',
      },
    );
    const error = await refusal(models.draftingModel.ask(question));
    expect(error).toMatchObject({
      provider: 'openai',
      failure: 'OPENAI_API_KEY is not set',
    });
    expect(models.scenarioModel).not.toBe(models.draftingModel);
  });
});
