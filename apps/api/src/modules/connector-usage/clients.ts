import { createHash } from 'node:crypto';

import type { ConnectorClient } from '@agentrail/contracts';

import { agentOfClient } from '../../domain/agent-names.js';

const CLIENT_OF_AGENT: Readonly<Record<string, ConnectorClient>> = {
  'Claude Code': 'claude',
  Claude: 'claude',
  ChatGPT: 'chatgpt',
  Codex: 'codex',
  Cursor: 'cursor',
};

/**
 * The client an MCP request is counted under, from the MCP client name it
 * carried; Claude Code counts as Claude, and no name or any other agent's
 * counts as other.
 */
export function connectorClientOf(mcpClient: string | null): ConnectorClient {
  const agent = agentOfClient(mcpClient);
  return (agent === null ? undefined : CLIENT_OF_AGENT[agent.name]) ?? 'other';
}

/** What an event's verified principal says, as stored. */
export interface StoredPrincipal {
  readonly kind: string | null;
  readonly id: string | null;
  readonly actingUserId: string | null;
}

/**
 * The signed-in account a request counts toward: the user an agent acted
 * for, else the principal itself when it is a user. An app's own identity
 * (an OAuth client, an API key, an agent) acting for nobody is no account.
 * Kept as the SHA-256 of the stored value, so every account has one length
 * whatever the source sent.
 */
export function accountOf(principal: StoredPrincipal): string | null {
  const account =
    principal.actingUserId ?? (principal.kind === 'user' ? principal.id : null);
  return account === null
    ? null
    : createHash('sha256').update(account).digest('hex');
}
