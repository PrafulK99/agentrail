import { createHash } from 'node:crypto';

import { CliError, EXIT } from './errors.js';

/**
 * An Agentrail environment: its MCP server, which publishes where to sign in,
 * and the public OAuth client the CLI signs in with there. A client ID is not
 * a secret; each environment has its own, so a token from one is never sent
 * to the other.
 */
export interface Environment {
  readonly name: EnvironmentName;
  readonly mcpUrl: string;
  readonly serverOrigin?: string;
  /** Absent until the environment exists. */
  readonly clientId: string | undefined;
}

export const ENVIRONMENT_NAMES = ['prod', 'dev'] as const;
export type EnvironmentName = (typeof ENVIRONMENT_NAMES)[number];

/** Dev exists only where `AGENTRAIL_DEV_MCP_URL` names its MCP server. A
 * self-hosted server needs neither: `--server` or `AGENTRAIL_SERVER` names it. */
export type Environments = Readonly<{
  prod: Environment;
  dev: Environment | undefined;
}>;

/** Where Agentrail's own developers point the dev environment. */
export const DEV_MCP_URL_VARIABLE = 'AGENTRAIL_DEV_MCP_URL';

const PROD: Environment = {
  name: 'prod',
  mcpUrl: 'https://mcp.agentrail.co/mcp',
  clientId: 'client_01M7MJJRFA95DB2VF3FC7F2SPH',
};
const DEV_CLIENT_ID = 'client_01M419D7ZGXFG7EYMBGNGP61GY';

/**
 * The environments a process can use: prod always, and dev when
 * `AGENTRAIL_DEV_MCP_URL` names its MCP server. The dev server's address is
 * not built in, so a public build names no internal host.
 */
export function environmentsFrom(
  env: Readonly<Record<string, string | undefined>>,
): Environments {
  const devUrl = env[DEV_MCP_URL_VARIABLE]?.trim();
  return {
    prod: PROD,
    dev:
      devUrl === undefined || devUrl === ''
        ? undefined
        : { name: 'dev', mcpUrl: devUrl, clientId: DEV_CLIENT_ID },
  };
}

function isEnvironmentName(value: string): value is EnvironmentName {
  return (ENVIRONMENT_NAMES as readonly string[]).includes(value);
}

/** An explicit server is an origin, with cleartext allowed only on loopback. */
export function canonicalServerOrigin(value: string): string {
  const malformed = () =>
    new CliError(
      EXIT.usage,
      'Use an HTTP(S) URL without credentials, query, or fragment for --server or AGENTRAIL_SERVER.',
    );
  const authority = /^https?:\/\/([^/\\?#]+)/i.exec(value)?.[1];
  if (
    authority === undefined ||
    authority.includes('@') ||
    /[?#]/.test(value)
  ) {
    throw malformed();
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    if (error instanceof TypeError) throw malformed();
    throw error;
  }
  if (url.username || url.password) throw malformed();
  if (
    url.protocol === 'http:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  ) {
    throw new CliError(
      EXIT.usage,
      'Use https:// for a non-loopback Agentrail server. HTTP is only supported on localhost, 127.0.0.1, and [::1].',
    );
  }
  return url.origin;
}

/** Keep existing Cloud account and file names. Explicit origins get their own namespace. */
export function environmentKey(environment: Environment): string {
  return environment.serverOrigin === undefined
    ? environment.name
    : 'server-' +
        createHash('sha256').update(environment.serverOrigin).digest('hex');
}

/** An explicit server takes precedence over the configured Cloud environment. */
export function selectEnvironment(
  flag: string | undefined,
  runtime: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly environments: Environments;
  },
  serverFlag?: string,
): Environment {
  const envServer = runtime.env.AGENTRAIL_SERVER?.trim();
  const server = serverFlag ?? (envServer !== '' ? envServer : undefined);
  if (server !== undefined) {
    const serverOrigin = canonicalServerOrigin(server);
    const mcpUrl = `${serverOrigin}/mcp`;
    if (mcpUrl === runtime.environments.prod.mcpUrl)
      return runtime.environments.prod;
    return { name: 'prod', serverOrigin, mcpUrl, clientId: undefined };
  }
  const chosen = flag ?? runtime.env.AGENTRAIL_ENV ?? 'prod';
  if (!isEnvironmentName(chosen)) {
    throw new CliError(
      EXIT.usage,
      `Unknown environment "${chosen}". Use one of: ${ENVIRONMENT_NAMES.join(', ')}.`,
    );
  }
  const environment = runtime.environments[chosen];
  if (environment === undefined) {
    throw new CliError(
      EXIT.usage,
      `The ${chosen} environment is for Agentrail's own developers: set ${DEV_MCP_URL_VARIABLE} to its MCP server URL.`,
    );
  }
  return environment;
}

/** The client ID of an environment that exists; a clear refusal otherwise. */
export function clientIdOf(environment: Environment): string {
  if (environment.clientId === undefined) {
    throw new CliError(
      EXIT.usage,
      `Agentrail ${environment.name} is not available yet. Point the CLI at your own server: pass --server <url> or set AGENTRAIL_SERVER.`,
    );
  }
  return environment.clientId;
}

/**
 * Whether a sign-in's server is Agentrail's own, which is on the MCP host:
 * its issuer is the MCP server's origin (the MCP server's own OAuth
 * provider). An external authorization server is on an origin of its own.
 */
export function signsInOnMcpHost(
  environment: Environment,
  tokenEndpoint: string,
): boolean {
  return new URL(tokenEndpoint).origin === new URL(environment.mcpUrl).origin;
}
