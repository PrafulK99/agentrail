import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type SiteEvidence,
  type SummaryFacts,
} from '@agentrail/agent-readiness';
import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';
import { expect, it } from 'vitest';

import { createReadinessModelServices } from '../../../../src/inngest/functions/agent-readiness/model-services.js';
import { ReadinessSettingNotSetError } from '../../../../src/modules/agent-readiness/setting-not-set-error.js';
import type { ModelProvidersConfig } from '../../../../src/plugins/config.js';
import {
  READINESS_TEST_MODELS,
  unaskedSources,
} from '../../../support/readiness.js';

/**
 * Where each owner's model questions go, through the real router and clients:
 * a local server stands in for Azure OpenAI and answers each question in its
 * shape (synthetic answers). The routes are config's defaults.
 */

const evidence: SiteEvidence = {
  site: 'example.com',
  codeFacts: {
    openapi: null,
    graphql: null,
    mcpServer: null,
    mcpApp: null,
    pricing: null,
  },
  homepage: {
    readable: true,
    url: 'https://example.com/',
    status: 200,
    text: 'Send transactional email from your app.',
    title: 'Example Mail',
    links: [],
  },
};
const subject = { domain: 'example.com', brand: 'Example Mail' };
const facts = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/openai/summary-facts.json', import.meta.url),
    'utf8',
  ),
) as SummaryFacts;

/** A stand-in for Azure: the product term's question gets a term, the summary's a sentence. */
async function azure() {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    request.on('end', () => {
      const body = JSON.parse(text) as {
        model: string;
        response_format?: { json_schema: { name: string } };
      };
      const question = body.response_format?.json_schema.name ?? 'summary';
      asked.push(`${question} ${body.model} ${String(request.url)}`);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          // Azure names the deployment's model on every answer.
          model: 'gpt-6-luna-2026-09-22',
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content:
                  question === 'product_term'
                    ? '{"term":"email API"}'
                    : 'Strongest in discovery.',
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/openai/v1/`,
    asked,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function services(providers: Omit<ModelProvidersConfig, 'requestTimeoutMs'>) {
  return createReadinessModelServices({
    // The company category reads the database; these questions do not.
    database: undefined as unknown as DatabaseRuntime['db'],
    store: new Promise<BlobStore>(() => undefined),
    sources: unaskedSources(),
    models: {
      ...READINESS_TEST_MODELS,
      providers: { requestTimeoutMs: 5_000, ...providers },
    },
  });
}

// Fails if someone wires a public scan's summary or product term to a
// workspace's route (Luna, Anthropic), a workspace's to a public one, or
// lets a question whose provider has no key go to another provider that has
// one -- OpenAI's own API included.
it("asks each owner's questions of its own route's provider, never another", async () => {
  const stand = await azure();
  try {
    const both = services({
      azureOpenAiBaseUrl: stand.baseUrl,
      azureOpenAiApiKey: 'azure-key',
    });

    expect(await both.summary.public.write(facts, true)).toEqual({
      summary: 'Strongest in discovery.',
      error: null,
    });
    expect(
      (await both.lookups.public.productTerm(subject, evidence, true)).answer,
    ).toEqual({
      status: 'written',
      term: 'email API',
      model: 'azure:gpt-6.1-terra',
      question: 'product-term@2',
    });
    expect(stand.asked).toEqual([
      'summary gpt-6.1-terra /openai/v1/chat/completions',
      'product_term gpt-6.1-terra /openai/v1/chat/completions',
    ]);

    // A workspace's summary is Luna's deployment on the same Azure resource;
    // its product term is Anthropic's, whose key is not set here: not asked,
    // naming the key.
    expect(await both.summary.workspace.write(facts, true)).toEqual({
      summary: 'Strongest in discovery.',
      error: null,
    });
    const term = await both.lookups.workspace.productTerm(
      subject,
      evidence,
      true,
    );
    expect(term.error).toBeInstanceOf(ReadinessSettingNotSetError);
    expect(term.error).toMatchObject({ setting: 'ANTHROPIC_API_KEY' });
    expect(stand.asked).toEqual([
      'summary gpt-6.1-terra /openai/v1/chat/completions',
      'product_term gpt-6.1-terra /openai/v1/chat/completions',
      'summary gpt-6-luna /openai/v1/chat/completions',
    ]);
  } finally {
    await stand.close();
  }

  // Azure not set, the others set: Azure's questions are not asked, naming
  // Azure's setting, rather than spending another provider's key.
  const noAzure = services({
    anthropicApiKey: 'anthropic-key',
    openaiApiKey: 'openai-key',
  });
  expect((await noAzure.summary.public.write(facts, true)).error).toMatchObject(
    { setting: 'AZURE_OPENAI_BASE_URL' },
  );
  expect(
    (await noAzure.lookups.public.productTerm(subject, evidence, true)).error,
  ).toMatchObject({ setting: 'AZURE_OPENAI_BASE_URL' });
  expect(
    (await noAzure.summary.workspace.write(facts, true)).error,
  ).toMatchObject({ setting: 'AZURE_OPENAI_BASE_URL' });
});
