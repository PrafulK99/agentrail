import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createGettingInService } from '../../../src/modules/brand-vaults/attempts/getting-in-service.js';
import type { SimulationInbox } from '../../../src/ports/simulation-inbox.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * The mail route for an explorer on an MCP server it signs in to with our
 * saved login: Agentrail's server signs in through an emailed code (D2's
 * sign-in check, 2026-11-21), which reaches the explorer only through
 * read_mail.
 */

const NOW = new Date('2026-11-21T12:00:00Z');

async function exploreAttempt(runtime: DatabaseRuntime, ended: boolean) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const row = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'explore',
      surface: 'mcp_server',
      started_at: NOW,
      model: 'anthropic:claude-opus-5-5',
      ...(ended
        ? {
            ended_at: new Date(NOW.getTime() + 60_000),
            failure_cause: 'The agent ended without reporting.',
          }
        : {}),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { scope, attemptId: row.id };
}

function serviceReading(runtime: DatabaseRuntime, since: Date[]) {
  const inbox = {
    addressOf: (id: string) =>
      `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
    messagesSince: (_address: string, from: Date) => {
      since.push(from);
      return Promise.resolve([]);
    },
    newestMessage: () => Promise.reject(new Error('not read here')),
    deleteMessages: () => Promise.resolve(),
  } satisfies SimulationInbox;
  return createGettingInService({
    database: runtime.db,
    tokenKey: Buffer.alloc(32, 9),
    inbox,
    publisher: { publish: () => Promise.resolve() },
  });
}

describe('an explore attempt reading mail', () => {
  // Fails if someone keeps the mail route to getting in and keys: an MCP
  // server's mailed sign-in code would never reach the explorer.
  it("reads the workspace inbox from just before the attempt's start", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, attemptId } = await exploreAttempt(runtime, false);
      const since: Date[] = [];
      expect(
        await serviceReading(runtime, since).readMail(scope, attemptId, {
          after: undefined,
          seen: [],
        }),
      ).toEqual({ kind: 'messages', messages: [] });
      expect(since).toEqual([new Date(NOW.getTime() - 60_000)]);
    });
  });

  // Fails if someone narrows the ended-row guard (as commit 5282268f1 once
  // rewrote it): an ended explore would fall into the keys and explore
  // branch and read a later attempt's code.
  it('refuses an explore attempt that has ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, attemptId } = await exploreAttempt(runtime, true);
      const since: Date[] = [];
      expect(
        await serviceReading(runtime, since).readMail(scope, attemptId, {
          after: undefined,
          seen: [],
        }),
      ).toEqual({ kind: 'refused' });
      expect(since).toEqual([]);
    });
  });
});
