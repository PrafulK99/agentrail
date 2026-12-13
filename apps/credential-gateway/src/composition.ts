import type { Logger } from 'pino';

import type { CredentialGatewayConfig } from './config.js';
import { createByokResolver } from './credentials/byok-resolver.js';
import { createProviderCredentials } from './credentials/provider-credential.js';
import { createProviderSessions } from './credentials/provider-session.js';
import { createProviderEndpoints } from './forwarding/provider-endpoint.js';
import { createPersonaForwarder } from './persona/persona-forwarder.js';
import { createGatewayServer, type GatewayServer } from './server.js';
import { createUsageSender, type UsageSender } from './usage/usage-sender.js';

/**
 * Configuration into parts, once. Nothing below this reads the environment,
 * and nothing above it knows how the parts are made.
 */
export function composeGateway(input: {
  readonly config: CredentialGatewayConfig;
  readonly logger: Logger;
}): { readonly server: GatewayServer; readonly usage: UsageSender } {
  const usage = createUsageSender({
    controlUrl: input.config.AGENTRAIL_CONTROL_URL,
    secret: input.config.AGENTRAIL_RUN_TOKEN_SECRET,
    logger: input.logger,
    now: () => new Date(),
  });
  const server = createGatewayServer({
    secret: input.config.AGENTRAIL_RUN_TOKEN_SECRET,
    endpointFor: createProviderEndpoints(input.config),
    credentials: createProviderCredentials(input.config),
    byok: createByokResolver({
      controlUrl: input.config.AGENTRAIL_CONTROL_URL,
      secret: input.config.AGENTRAIL_RUN_TOKEN_SECRET,
      logger: input.logger,
      now: () => Date.now(),
    }),
    sessions: createProviderSessions({
      headersTimeoutMs: input.config.AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS,
      now: () => Date.now(),
    }),
    headersTimeoutMs: input.config.AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS,
    usage,
    persona: createPersonaForwarder({
      controlUrl: input.config.AGENTRAIL_CONTROL_URL,
      secret: input.config.AGENTRAIL_RUN_TOKEN_SECRET,
      now: () => new Date(),
    }),
    logger: input.logger,
    now: () => Date.now(),
  });
  const keepAliveSeconds = input.config.AGENTRAIL_HTTP_KEEP_ALIVE_SECONDS;
  if (keepAliveSeconds !== undefined) {
    server.keepAliveTimeout = keepAliveSeconds * 1000;
  }
  return { server, usage };
}
