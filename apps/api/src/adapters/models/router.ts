import { InvariantViolationError } from '../../errors/index.js';
import type { ModelProvidersConfig } from '../../plugins/config.js';
import {
  routeProviderOf,
  type ModelClient,
  type ModelProvider,
} from '../../ports/model-client.js';
import type {
  RecordModelCall,
  SpendAttribution,
} from '../../ports/model-spend.js';
import {
  anthropicAgentAccess,
  createAnthropicMessagesClient,
} from './anthropic-messages.js';
import { OPENAI_BASE_URL, createOpenAiChatClient } from './openai-chat.js';
import { recordingAsk } from './recording-model.js';

/**
 * The model router: a route, `provider:model`, to the client that asks that
 * provider. Each question has a route per audience in config (a workspace's
 * scans, public ones), so moving a question to another provider is a change
 * of setting. A route whose provider has no credentials is not set, naming
 * the setting it needs: it never goes to another provider instead, so a
 * missing key can never quietly spend another provider's money.
 *
 * Adding a provider: its name in `MODEL_PROVIDERS`, its credentials in
 * `ModelProvidersConfig` (and in `argus/<env>/api` and the API stack's
 * mapping), and a case below on the wire protocol it speaks --
 * `openai-chat.ts`, `anthropic-messages.ts`, or a new client of the same
 * port. The questions, the services and scoring do not change.
 *
 * Spend: every caller says who its calls are for. With an attribution, the
 * client it gets is wrapped in the recording decorator (`recording-model.ts`),
 * which records each billed answer through `record` before it is handed back
 * -- one place, so no caller can forget it. `null` is the explicit "not
 * recorded", for a module not in Usage yet.
 */
export interface ModelRouter {
  /** The route's client, or the setting its provider needs that is not set. */
  clientFor(
    route: string,
    attribution: SpendAttribution | null,
  ): ModelClient | { readonly notSet: string };
  /**
   * For an agent that calls the model itself from a sandbox: the model's id,
   * the host its calls go to, and the headers the sandbox's network adds
   * there (the key). Or what is not set: the provider's key, or an agent for
   * that provider in the discovery image, which holds Claude Code alone.
   */
  agentAccessFor(route: string): AgentModelAccess | { readonly notSet: string };
}

export interface AgentModelAccess {
  readonly model: string;
  readonly host: string;
  readonly headers: Readonly<Record<string, string>>;
}

export function createModelRouter(
  config: ModelProvidersConfig,
  record?: RecordModelCall,
): ModelRouter {
  const { requestTimeoutMs } = config;
  // One client per provider, made the first time a route names it.
  const clients = new Map<ModelProvider, ModelClient>();

  const make = (
    provider: ModelProvider,
  ): ModelClient | { readonly notSet: string } => {
    switch (provider) {
      case 'anthropic':
        return config.anthropicApiKey
          ? createAnthropicMessagesClient({
              apiKey: config.anthropicApiKey,
              requestTimeoutMs,
            })
          : { notSet: 'ANTHROPIC_API_KEY' };
      case 'openai':
        return config.openaiApiKey
          ? createOpenAiChatClient({
              provider,
              baseUrl: OPENAI_BASE_URL,
              apiKey: config.openaiApiKey,
              requestTimeoutMs,
            })
          : { notSet: 'OPENAI_API_KEY' };
      case 'azure':
        if (!config.azureOpenAiBaseUrl)
          return { notSet: 'AZURE_OPENAI_BASE_URL' };
        if (!config.azureOpenAiApiKey)
          return { notSet: 'AZURE_OPENAI_API_KEY' };
        return createOpenAiChatClient({
          provider,
          baseUrl: config.azureOpenAiBaseUrl,
          apiKey: config.azureOpenAiApiKey,
          requestTimeoutMs,
        });
    }
  };

  const clientOf = (route: string) => {
    const provider = providerOf(route);
    const known = clients.get(provider);
    if (known) return known;
    const made = make(provider);
    if ('ask' in made) clients.set(provider, made);
    return made;
  };

  return {
    agentAccessFor(route) {
      const provider = providerOf(route);
      const model = route.slice(route.indexOf(':') + 1);
      if (provider !== 'anthropic')
        return {
          notSet: `an agent for ${provider} in the discovery image (route ${route})`,
        };
      return config.anthropicApiKey
        ? { model, ...anthropicAgentAccess(config.anthropicApiKey) }
        : { notSet: 'ANTHROPIC_API_KEY' };
    },
    clientFor(route, attribution) {
      const client = clientOf(route);
      if (attribution === null || 'notSet' in client) return client;
      if (record === undefined) {
        throw new InvariantViolationError(
          `A recorded client was asked for route ${route} on a router with no recorder`,
        );
      }
      return {
        provider: client.provider,
        ask: recordingAsk((question) => client.ask(question), client.provider, {
          record,
          attribution,
        }),
      };
    },
  };
}

/** The route's provider; config only lets through routes that name one. */
function providerOf(route: string): ModelProvider {
  const provider = routeProviderOf(route);
  if (provider === undefined)
    throw new InvariantViolationError(
      `the model route ${route} names no provider the router knows`,
    );
  return provider;
}
