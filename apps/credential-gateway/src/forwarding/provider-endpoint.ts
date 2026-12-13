import type { CredentialGatewayConfig } from '../config.js';
import { vendorAzureRouteOf } from '../credentials/vendor-azure.js';

/**
 * Where a provider is, and which header carries its credential.
 *
 * This is the only provider knowledge in the gateway, and it is genuinely
 * provider knowledge rather than agent knowledge: two agents talking to
 * Anthropic both send `x-api-key`, because that is what Anthropic reads. Add a
 * third agent behind an existing provider and nothing here changes -- which is
 * the same reason the control plane keys its credential variables by provider
 * too.
 *
 * The signed run token selects the provider. Admission checks its method and
 * path before the endpoint is resolved or a credential is attached.
 */

export interface ProviderEndpoint {
  readonly host: string;
  /**
   * Always 443 in production, and a field rather than a constant so that a
   * test can put a stand-in provider on a local port. The failure paths --
   * a provider that accepts a connection and says nothing, a token that dies
   * mid-stream, a client that leaves -- have no other boundary at which they
   * can be shown, and they are where both of this service's process-killing
   * defects lived.
   */
  readonly port: number;
  /**
   * Always true in production, and a field for the same reason `port` is one:
   * a stand-in provider cannot present a certificate this process would
   * accept, and the paths that need one -- a token dying mid-stream, a
   * provider that never answers, a container that leaves -- have no other
   * boundary at which they can be shown. Both of this service's
   * process-killing defects lived on those paths with no test of any kind.
   */
  readonly secure: boolean;
  /**
   * Where the key goes. Anthropic reads `x-api-key`, as does DeepSeek's
   * Anthropic-compatible API; Azure OpenAI reads `api-key`; Google's
   * Gemini API reads `x-goog-api-key`; Cursor, xAI and Meta read
   * `Authorization: Bearer`. Sending more than one
   * would hand a provider a credential it did not ask for in a header it may
   * still log. Azure's WebSocket upgrade does not take its key as a bearer
   * token: measured, it answers 302 to a URL carrying the key in its query.
   */
  readonly credentialHeader:
    'x-api-key' | 'api-key' | 'x-goog-api-key' | 'authorization';
  readonly credentialPrefix: string;
  /**
   * Put before the path the agent asked for. Azure serves OpenAI's API under
   * `/openai`, so an agent's `/v1/responses` is Azure's
   * `/openai/v1/responses`; DeepSeek serves Anthropic's API under
   * `/anthropic`.
   * Absent, the agent's path as it is.
   */
  readonly pathPrefix?: string;
  /**
   * Present for a provider whose key is only ever traded for a session: the
   * client sends the key once, to this path, and every later call carries the
   * session token it got back. Cursor's tokens live an hour (measured), so
   * handing one to a container would leave a working credential for our
   * account inside it, and on the host's disk, after the run. the credential rules forbid
   * that, so this gateway answers that path itself with stand-ins and puts its
   * own session on every other call -- see `provider-session.ts`.
   */
  readonly session?: { readonly exchangePath: string };
  /**
   * Optional default query parameters preserved from a custom BYOK base URL
   * (for example, Azure `api-version`) and appended when not already present.
   */
  readonly defaultQueryParams?: Readonly<Record<string, string>>;
  /**
   * Validated public IP address pinned during SSRF DNS verification so the
   * outbound HTTP/WebSocket socket cannot rebind to a private IP.
   */
  readonly resolvedAddress?: {
    readonly address: string;
    readonly family: 4 | 6;
  };
}

const ENDPOINTS: Readonly<Record<string, ProviderEndpoint>> = {
  anthropic: {
    host: 'api.anthropic.com',
    port: 443,
    secure: true,
    credentialHeader: 'x-api-key',
    credentialPrefix: '',
  },
  cursor: {
    host: 'api2.cursor.sh',
    port: 443,
    secure: true,
    credentialHeader: 'authorization',
    credentialPrefix: 'Bearer ',
    session: { exchangePath: '/auth/exchange_user_api_key' },
  },
  google: {
    host: 'generativelanguage.googleapis.com',
    port: 443,
    secure: true,
    credentialHeader: 'x-goog-api-key',
    credentialPrefix: '',
  },
  xai: {
    host: 'api.x.ai',
    port: 443,
    secure: true,
    credentialHeader: 'authorization',
    credentialPrefix: 'Bearer ',
  },
  meta: {
    host: 'api.meta.ai',
    port: 443,
    secure: true,
    credentialHeader: 'authorization',
    credentialPrefix: 'Bearer ',
  },
  // DeepSeek's models, through its Anthropic-compatible API: what it spent
  // arrives in Anthropic's own usage events, which this gateway already reads.
  deepseek: {
    host: 'api.deepseek.com',
    port: 443,
    secure: true,
    credentialHeader: 'x-api-key',
    credentialPrefix: '',
    pathPrefix: '/anthropic',
  },
};

const OPENAI_ENDPOINT: ProviderEndpoint = {
  host: 'api.openai.com',
  port: 443,
  secure: true,
  credentialHeader: 'authorization',
  credentialPrefix: 'Bearer ',
};

/**
 * Vendor endpoints for organizations that configure BYOK with
 * `backend: 'direct'`. OpenAI keys go to `api.openai.com` as bearer tokens.
 */
export const DIRECT_PROVIDER_ENDPOINTS: Readonly<
  Record<string, ProviderEndpoint>
> = {
  ...ENDPOINTS,
  openai: OPENAI_ENDPOINT,
};

/**
 * Every header a credential could arrive in, so the one we do not use is
 * removed rather than passed through. A container presents a run token in
 * whichever header its agent puts it in, and that token is worth nothing
 * upstream -- but forwarding it would leave a second, confusing credential on
 * a request that already has the real one.
 */
export const CREDENTIAL_HEADERS: readonly string[] = [
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'authorization',
];

/**
 * Each provider's endpoint for runs on the deployment's own account. The
 * deployment's Azure resource serves OpenAI models where it has one
 * (`credentials/vendor-azure.ts`); otherwise a configured OpenAI key enables
 * OpenAI's own API.
 */
export function createProviderEndpoints(
  config: Pick<
    CredentialGatewayConfig,
    'AZURE_OPENAI_BASE_URL' | 'AZURE_OPENAI_API_KEY' | 'OPENAI_API_KEY'
  >,
): (provider: string) => ProviderEndpoint | undefined {
  const endpoints: Record<string, ProviderEndpoint> = { ...ENDPOINTS };
  const azure = vendorAzureRouteOf(config);
  if (azure !== undefined) {
    endpoints.openai = azure.endpoint;
  } else if (config.OPENAI_API_KEY !== undefined) {
    endpoints.openai = OPENAI_ENDPOINT;
  }
  return (provider) =>
    Object.hasOwn(endpoints, provider) ? endpoints[provider] : undefined;
}
