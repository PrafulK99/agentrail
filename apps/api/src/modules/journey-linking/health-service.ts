import type { DatabaseRuntime } from '@agentrail/db';

import {
  findOldestPendingReceivedAt,
  findWorkspacesWithPendingCalls,
} from './repository.js';

export interface JourneyLinkingHealth {
  page(after: string | null): Promise<{
    readonly after: string | null;
    readonly sampledWorkspaces: number;
    readonly oldestPendingSeconds: number;
  }>;
}

/**
 * Only scopes cross tenants. The page's oldest pending call is one query
 * that keeps both predicates of each scope: two round trips per page,
 * however many workspaces it holds.
 */
export function createJourneyLinkingHealth(input: {
  readonly database: DatabaseRuntime['db'];
  readonly now?: () => Date;
  readonly pageSize?: number;
}): JourneyLinkingHealth {
  const pageSize = input.pageSize ?? 25;
  const now = input.now ?? (() => new Date());
  return {
    async page(after) {
      const scopes = await findWorkspacesWithPendingCalls(input.database, {
        after,
        limit: pageSize,
        includeUnstored: true,
      });
      const oldest = await findOldestPendingReceivedAt(input.database, scopes);
      const oldestPendingSeconds =
        oldest === null
          ? 0
          : Math.max(0, (now().getTime() - oldest.getTime()) / 1_000);
      return {
        after:
          scopes.length === pageSize
            ? (scopes.at(-1)?.workspaceId ?? null)
            : null,
        sampledWorkspaces: scopes.length,
        oldestPendingSeconds: Math.floor(oldestPendingSeconds),
      };
    },
  };
}
