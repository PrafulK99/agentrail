import { simulationRunTokenBaseUrl } from '@agentrail/simulation-tokens';

/**
 * What an agent's environment has to say for it to reach its provider through
 * the credential gateway.
 *
 * **This is provider knowledge, and it lives in the control plane on purpose.**
 * The runner is never told which agent it is running, so it cannot hold a name
 * like `ANTHROPIC_API_KEY`; whichever component resolved the image also
 * resolves the variables that image's agent expects, and that component is the
 * one that owns the catalogue. It is keyed by provider rather than by agent
 * because the provider decides both names: two agents talking to Anthropic
 * both read `ANTHROPIC_API_KEY`, and adding a third agent behind an existing
 * provider needs nothing here.
 *
 * **Nothing in here is a secret.** This module holds no provider keys; the
 * keys runs use are in the gateway. What a container is handed is a run token
 * worth nothing outside its own run and nothing after its expiry.
 *
 * A provider with no entry cannot be launched, and acceptance refuses it by
 * name rather than starting a container that could never authenticate.
 */

interface ProviderEnvironment {
  /** Where the agent looks for its key. It finds a run token there. */
  readonly credentialVariable: string;
  /**
   * Where the agent looks for the address of its provider. Codex ignores this
   * variable and takes the address from its own configuration key instead --
   * which is agent knowledge, so its image reads the variable and passes it
   * on. The name is the provider's conventional one either way.
   */
  readonly baseUrlVariable: string;
  /**
   * What the provider's own client libraries expect a base URL to end in.
   * Anthropic's is the host and the agent appends `/v1`; OpenAI's includes it.
   * Getting this wrong is a 404 from the gateway, not a silent misroute.
   */
  readonly baseUrlSuffix: string;
}

const PROVIDERS: Readonly<Record<string, ProviderEnvironment | null>> = {
  // The do-nothing agent (`images/do-nothing/`, model `none/none`) calls no
  // model, so its container is given no variable and the gateway never sees
  // it.
  none: null,
  anthropic: {
    credentialVariable: 'ANTHROPIC_API_KEY',
    baseUrlVariable: 'ANTHROPIC_BASE_URL',
    baseUrlSuffix: '',
  },
  openai: {
    credentialVariable: 'OPENAI_API_KEY',
    baseUrlVariable: 'OPENAI_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  // Cursor's own service. Its CLI takes the address as its endpoint and the
  // key as its API key; it trades that key for a session, which the gateway
  // answers with stand-ins (`provider-session.ts` there).
  cursor: {
    credentialVariable: 'CURSOR_API_KEY',
    baseUrlVariable: 'CURSOR_API_ENDPOINT',
    baseUrlSuffix: '',
  },
  // Google's Gemini API, under the names Antigravity and Google's own clients
  // read. Its clients append the API version (`/v1beta/...`) themselves.
  google: {
    credentialVariable: 'GEMINI_API_KEY',
    baseUrlVariable: 'GOOGLE_GEMINI_BASE_URL',
    baseUrlSuffix: '',
  },
  xai: {
    credentialVariable: 'XAI_API_KEY',
    baseUrlVariable: 'XAI_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  meta: {
    credentialVariable: 'META_API_KEY',
    baseUrlVariable: 'META_BASE_URL',
    baseUrlSuffix: '/v1',
  },
  // DeepSeek's models are asked through its Anthropic-compatible API, so the agent appends `/v1/messages` to the host
  // as it would for Anthropic; the gateway adds the provider's own prefix.
  deepseek: {
    credentialVariable: 'DEEPSEEK_API_KEY',
    baseUrlVariable: 'DEEPSEEK_BASE_URL',
    baseUrlSuffix: '',
  },
};

export function isLaunchableProvider(provider: string): boolean {
  return Object.hasOwn(PROVIDERS, provider);
}

/**
 * The environment a container is started with, set verbatim by the runner.
 *
 * The token appears twice, and both are load-bearing. In the credential
 * variable because an agent will not attach a credential it was never given --
 * Codex writes one to a file during login before it will send anything. In the
 * URL because the token has to be on every request, and Claude Code opens a
 * connection with a request that carries no credential header at all: without
 * the path, that request could be neither routed nor attributed to its run.
 */
export function providerEnvironmentFor(input: {
  readonly provider: string;
  readonly gatewayBaseUrl: string;
  readonly token: string;
}): Readonly<Record<string, string>> | undefined {
  const provider = Object.hasOwn(PROVIDERS, input.provider)
    ? PROVIDERS[input.provider]
    : undefined;
  if (provider === undefined) return undefined;
  if (provider === null) return {};

  return {
    [provider.credentialVariable]: input.token,
    [provider.baseUrlVariable]: simulationRunTokenBaseUrl({
      gatewayBaseUrl: input.gatewayBaseUrl,
      token: input.token,
      suffix: provider.baseUrlSuffix,
    }),
  };
}
