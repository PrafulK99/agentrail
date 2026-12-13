import type { Environment } from './environments.js';
import { CliError, EXIT } from './errors.js';
import { jsonObjectOf, send } from './http.js';
import type { Runtime } from './runtime.js';

/** Where an environment's MCP server says to sign in, and its endpoints. */
export interface SignInEndpoints {
  readonly resource: string;
  /** What a sign-in asks for, with a refresh token. */
  readonly scope: string;
  readonly deviceAuthorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  /** Absent where the authorization server offers no revocation (RFC 7009). */
  readonly revocationEndpoint: string | undefined;
}

/**
 * An external authorization server whose resource metadata names no scope
 * for the MCP server takes OpenID's standard scopes. Agentrail's own sign-in
 * server names its scope in the resource's metadata (RFC 9728
 * `scopes_supported`), so an environment on either one signs in.
 */
const OPENID_SCOPE = 'openid profile email offline_access';

function scopeOf(resourceMetadata: Record<string, unknown>): string {
  const named = resourceMetadata.scopes_supported;
  if (
    !Array.isArray(named) ||
    named.length === 0 ||
    !named.every((scope) => typeof scope === 'string')
  ) {
    return OPENID_SCOPE;
  }
  // offline_access asks for a refresh token, so a sign-in outlives its
  // short-lived access token.
  return [...new Set([...named, 'offline_access'])].join(' ');
}

async function getJson(
  runtime: Runtime,
  url: string,
): Promise<Record<string, unknown>> {
  const answer = await send(runtime, url, {
    headers: { accept: 'application/json' },
  });
  if (!answer.ok) {
    throw new CliError(EXIT.unavailable, `${url} answered ${answer.status}.`);
  }
  return jsonObjectOf(url, answer);
}

function stringField(
  value: Record<string, unknown>,
  key: string,
): string | undefined {
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}

/**
 * The MCP server's protected-resource metadata (RFC 9728) names its
 * authorization server, whose metadata names the device and token endpoints:
 * the same discovery an MCP host does. Nothing is guessed when a step fails.
 */
export async function discoverSignIn(
  runtime: Runtime,
  environment: Environment,
): Promise<SignInEndpoints> {
  const { mcpUrl, serverOrigin } = environment;
  if (serverOrigin !== undefined)
    return discoverLocalSignIn(runtime, serverOrigin, mcpUrl);
  const server = new URL(mcpUrl);
  const metadataUrl = new URL(
    `/.well-known/oauth-protected-resource${server.pathname}`,
    server,
  ).href;
  const resourceMetadata = await getJson(runtime, metadataUrl);
  const resource = stringField(resourceMetadata, 'resource');
  const servers = resourceMetadata.authorization_servers;
  const authorizationServer = Array.isArray(servers)
    ? (servers as unknown[])[0]
    : undefined;
  if (resource !== mcpUrl || typeof authorizationServer !== 'string') {
    throw new CliError(
      EXIT.unavailable,
      `${metadataUrl} does not describe ${mcpUrl} and where to sign in.`,
    );
  }

  const issuer = new URL(authorizationServer);
  const serverMetadata = await getJson(
    runtime,
    new URL('/.well-known/oauth-authorization-server', issuer).href,
  );
  const deviceAuthorizationEndpoint = stringField(
    serverMetadata,
    'device_authorization_endpoint',
  );
  const tokenEndpoint = stringField(serverMetadata, 'token_endpoint');
  if (!deviceAuthorizationEndpoint || !tokenEndpoint) {
    throw new CliError(
      EXIT.unavailable,
      `${issuer.origin} does not offer device sign-in.`,
    );
  }
  return {
    resource,
    scope: scopeOf(resourceMetadata),
    deviceAuthorizationEndpoint,
    tokenEndpoint,
    revocationEndpoint: stringField(serverMetadata, 'revocation_endpoint'),
  };
}

export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

async function discoverLocalSignIn(
  runtime: Runtime,
  origin: string,
  resource: string,
): Promise<SignInEndpoints> {
  const metadataUrl = new URL('/.well-known/oauth-authorization-server', origin)
    .href;
  const metadata = await getJson(runtime, metadataUrl);
  if (metadata.issuer !== origin) {
    throw new CliError(
      EXIT.unavailable,
      `${metadataUrl} does not name ${origin} as its issuer.`,
    );
  }
  const endpoint = (key: string): string | undefined => {
    const value = stringField(metadata, key);
    if (value === undefined) return undefined;
    let url: URL;
    try {
      url = new URL(value);
    } catch (error) {
      if (error instanceof TypeError) {
        throw new CliError(
          EXIT.unavailable,
          `${metadataUrl} advertises an invalid ${key}.`,
          { cause: error },
        );
      }
      throw error;
    }
    if (url.origin !== origin || url.username || url.password || url.hash) {
      throw new CliError(
        EXIT.unavailable,
        `${metadataUrl} advertises an invalid ${key}. Use an endpoint on ${origin}.`,
      );
    }
    return url.href;
  };
  const deviceAuthorizationEndpoint = endpoint('device_authorization_endpoint');
  const tokenEndpoint = endpoint('token_endpoint');
  if (!deviceAuthorizationEndpoint || !tokenEndpoint) {
    throw new CliError(
      EXIT.unavailable,
      `${origin} does not offer device sign-in.`,
    );
  }
  const registrationEndpoint = endpoint('registration_endpoint');
  return {
    resource,
    scope: 'mcp offline_access',
    deviceAuthorizationEndpoint,
    tokenEndpoint,
    revocationEndpoint: endpoint('revocation_endpoint'),
    ...(registrationEndpoint === undefined ? {} : { registrationEndpoint }),
  };
}

/** Registers a public device client with the selected Core OAuth server. */
export async function registerDeviceClient(
  runtime: Runtime,
  endpoints: SignInEndpoints,
): Promise<string> {
  const url = endpoints.registrationEndpoint;
  if (url === undefined) {
    throw new CliError(
      EXIT.unavailable,
      'The server does not advertise public OAuth client registration.',
    );
  }
  const answer = await send(runtime, url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Agentrail CLI',
      token_endpoint_auth_method: 'none',
      grant_types: [DEVICE_CODE_GRANT, 'refresh_token'],
      response_types: [],
      redirect_uris: [],
    }),
  });
  const body = jsonObjectOf(url, answer);
  const clientId = stringField(body, 'client_id');
  if (!answer.ok || !clientId) {
    const reason =
      stringField(body, 'error_description') ?? stringField(body, 'error');
    throw new CliError(
      EXIT.unavailable,
      `Could not register a public device client at ${url} (HTTP ${answer.status}${reason === undefined ? '' : `: ${reason}`}).`,
    );
  }
  return clientId;
}
