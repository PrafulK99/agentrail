import type { CredentialGatewayConfig } from '../config.js';
import { vendorAzureRouteOf } from './vendor-azure.js';

/**
 * "Give me the key for this run."
 *
 * Its own named file from the first day, because it is the one thing that
 * changes when keys stop being ours. Today a run uses Argus's own account and
 * the answer is a value from configuration. When a workspace brings its own
 * key, the answer becomes fetching that workspace's encrypted key and
 * decrypting it -- which means the gateway has to reach something it currently
 * does not, and that is an architectural change to design then rather than
 * guess now.
 *
 * Naming the capability is not a scaffold: there is one implementation and
 * one caller, and the shape it returns is what the forwarding path needs
 * rather than an abstraction waiting for a second answer.
 */

export interface ProviderCredentials {
  /** The real key for a provider, or nothing if this deployment has none. */
  forProvider(provider: string): string | undefined;
}

export function createProviderCredentials(
  config: CredentialGatewayConfig,
): ProviderCredentials {
  // OpenAI models go through the deployment's Azure resource where it has
  // one (`vendor-azure.ts`), and to OpenAI's own API on OPENAI_API_KEY
  // otherwise: the key always matches the endpoint `provider-endpoint.ts`
  // resolves from the same settings.
  const azure = vendorAzureRouteOf(config);
  const keys: Readonly<Record<string, string | undefined>> = {
    anthropic: config.ANTHROPIC_API_KEY,
    openai: azure === undefined ? config.OPENAI_API_KEY : azure.key,
    cursor: config.CURSOR_API_KEY,
    google: config.GEMINI_API_KEY,
    xai: config.XAI_API_KEY,
    meta: config.META_API_KEY,
    deepseek: config.DEEPSEEK_API_KEY,
  };
  return {
    forProvider: (provider) =>
      Object.hasOwn(keys, provider) ? keys[provider] : undefined,
  };
}
