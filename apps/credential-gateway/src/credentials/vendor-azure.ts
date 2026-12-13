import {
  CredentialGatewayConfigurationError,
  type CredentialGatewayConfig,
} from '../config.js';
import type { ProviderEndpoint } from '../forwarding/provider-endpoint.js';

/**
 * The deployment's own Azure OpenAI resource, which serves OpenAI models to
 * runs on the deployment's account in place of OpenAI's own API. It is one
 * unit, the address and its key together, and it is the deployment's: a
 * self-hosted gateway with only `OPENAI_API_KEY` never needs it, and a run
 * on an organization's own key (BYOK, `byok-resolver.ts`) never uses it,
 * whatever endpoint that key names.
 *
 * Read in one place so the endpoint and the key can never come from two
 * different answers: a key for OpenAI's API sent to an Azure host, or
 * Azure's key sent to OpenAI.
 */
export interface VendorAzureRoute {
  readonly endpoint: ProviderEndpoint;
  readonly key: string;
}

type AzureSettings = Pick<
  CredentialGatewayConfig,
  'AZURE_OPENAI_BASE_URL' | 'AZURE_OPENAI_API_KEY'
>;

/** Neither set: no Azure route. Both: the route. One: refused, naming the other. */
export function vendorAzureRouteOf(
  config: AzureSettings,
): VendorAzureRoute | undefined {
  const { AZURE_OPENAI_BASE_URL: baseUrl, AZURE_OPENAI_API_KEY: key } = config;
  if (baseUrl === undefined && key === undefined) return undefined;
  if (baseUrl === undefined || key === undefined)
    throw new CredentialGatewayConfigurationError(
      new Map([
        baseUrl === undefined
          ? ['AZURE_OPENAI_BASE_URL', 'is not set, and AZURE_OPENAI_API_KEY is']
          : [
              'AZURE_OPENAI_API_KEY',
              'is not set, and AZURE_OPENAI_BASE_URL is',
            ],
      ]),
    );
  const azure = new URL(baseUrl);
  return {
    endpoint: {
      host: azure.hostname,
      port: azure.port === '' ? 443 : Number(azure.port),
      secure: true,
      credentialHeader: 'api-key',
      credentialPrefix: '',
      // `/openai/v1/` less the `/v1` every agent's own path starts with.
      pathPrefix: azure.pathname.replace(/\/v1\/?$/, ''),
    },
    key,
  };
}
