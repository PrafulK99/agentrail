import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  ApplicationError,
  type ApplicationErrorOptions,
} from '../../errors/index.js';

const AUTH_MD_MAX_BYTES = 262_144;

export interface AgentAuthServiceConfig {
  resource: string;
  authorizationServer: string;
  authMdSourceUrl: string;
  authMdTimeoutMs: number;
}

export interface AgentCredentialSecurityFacts {
  recordRevocation(input: {
    registrationId: string;
    tokenId: string;
  }): Promise<void>;
}

export interface AgentAuthService {
  protectedResourceMetadata(): {
    resource: string;
    authorization_servers: [string];
    scopes_supported: ['discovery:read', 'product:access'];
    bearer_methods_supported: ['header'];
  };
  resourceMetadataUrl(): string;
  loadAuthMd(): Promise<string>;
}

async function readBoundedBody(response: Response): Promise<string> {
  const declaredLength = response.headers.get('content-length');
  if (
    declaredLength !== null &&
    Number.parseInt(declaredLength, 10) > AUTH_MD_MAX_BYTES
  ) {
    throw new AgentAuthInstructionsUnavailableError();
  }
  if (!response.body) throw new AgentAuthInstructionsUnavailableError();

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const reader: ReadableStreamDefaultReader<Uint8Array> =
    response.body.getReader();
  let next = await reader.read();
  while (!next.done) {
    byteLength += next.value.byteLength;
    if (byteLength > AUTH_MD_MAX_BYTES) {
      // Complete stream cancellation before returning the bounded-body error.
      // eslint-disable-next-line no-await-in-loop
      await reader.cancel();
      throw new AgentAuthInstructionsUnavailableError();
    }
    chunks.push(next.value);
    // A ReadableStream reader advances sequentially; the next read depends on
    // the previous chunk and cannot be parallelized.
    // eslint-disable-next-line no-await-in-loop
    next = await reader.read();
  }
  const body = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(body);
}

export function createAgentAuthService(
  config: AgentAuthServiceConfig,
): AgentAuthService {
  return {
    protectedResourceMetadata: () => ({
      resource: config.resource,
      // An issuer identifier, as RFC 9728 requires: AuthKit's has no trailing
      // slash, and the configured URL always gains one when it is parsed.
      authorization_servers: [new URL(config.authorizationServer).origin],
      scopes_supported: ['discovery:read', 'product:access'],
      bearer_methods_supported: ['header'],
    }),
    resourceMetadataUrl: () =>
      new URL('/.well-known/oauth-protected-resource', config.resource).href,
    async loadAuthMd() {
      try {
        const response = await fetch(config.authMdSourceUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: { accept: 'text/markdown, text/plain;q=0.9' },
          signal: AbortSignal.timeout(config.authMdTimeoutMs),
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (
          response.status !== 200 ||
          (!contentType.startsWith('text/markdown') &&
            !contentType.startsWith('text/plain'))
        ) {
          throw new AgentAuthInstructionsUnavailableError();
        }
        return await readBoundedBody(response);
      } catch (error) {
        if (error instanceof AgentAuthInstructionsUnavailableError) throw error;
        throw new AgentAuthInstructionsUnavailableError({ cause: error });
      }
    },
  };
}

export function createAgentCredentialSecurityFacts({
  database,
  audits = auditWriter,
}: {
  database: DatabaseRuntime['db'];
  audits?: AuditWriter;
}): AgentCredentialSecurityFacts {
  return {
    recordRevocation: (input) =>
      database.transaction().execute(async (transaction) => {
        await audits.append(transaction, {
          orgId: null,
          attribution: {
            caller: {
              type: 'external_auth',
              ref: 'external_auth_provider',
            },
            authorityUserId: null,
            authenticationMode: 'external_auth',
          },
          action: 'agent.credential_revocation_observed',
          resourceType: 'agent_registration',
          resourceRef: input.registrationId,
          metadata: { tokenId: input.tokenId },
          correlationId: null,
          dedupeKey: `agent-revocation:${input.registrationId}:${input.tokenId}`,
        });
      }),
  };
}

export class AgentAuthInstructionsUnavailableError extends ApplicationError {
  readonly code = 'AGENT_AUTH_INSTRUCTIONS_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(options?: ApplicationErrorOptions) {
    super(
      'Agent sign-in instructions are not available right now. Try again in a moment.',
      options,
    );
  }
}
