import type { BrandAttemptKind, SimulationSurface } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { findHoldingAttempt } from '../../../src/modules/brand-vaults/attempts/attempt-repository.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * The one-at-a-time lane on PostgreSQL (parent's ruling, 2026-11-21): the
 * attempts that read mail or are handed a login (getting in, keys, every
 * explore, a web-app job, a CLI job) wait for each other, in both
 * directions; a job on an API or an MCP server waits only for its own pair.
 */

const holderCases: readonly {
  readonly name: string;
  readonly unended: { kind: BrandAttemptKind; surface: SimulationSurface };
  readonly opening: { kind: BrandAttemptKind; surface: SimulationSurface };
  readonly held: boolean;
}[] = [
  {
    name: 'a web-app job waits for an MCP explore',
    unended: { kind: 'explore', surface: 'mcp_server' },
    opening: { kind: 'job', surface: 'web_app' },
    held: true,
  },
  {
    name: 'an MCP explore waits for a web-app job',
    unended: { kind: 'job', surface: 'web_app' },
    opening: { kind: 'explore', surface: 'mcp_server' },
    held: true,
  },
  {
    name: 'getting in waits for a CLI job',
    unended: { kind: 'job', surface: 'cli' },
    opening: { kind: 'getting_in', surface: 'web_app' },
    held: true,
  },
  {
    name: 'a CLI job waits for keys',
    unended: { kind: 'keys', surface: 'api' },
    opening: { kind: 'job', surface: 'cli' },
    held: true,
  },
  {
    name: 'an API job runs beside a web-app explore',
    unended: { kind: 'explore', surface: 'web_app' },
    opening: { kind: 'job', surface: 'api' },
    held: false,
  },
];

describe('findHoldingAttempt', () => {
  // Fails if someone changes `usesBrowserSession` and not the SQL that
  // mirrors it (a CLI job was missing from it before D7), so two attempts
  // read each other's sign-in codes or share the signed-in browser.
  it.each(holderCases)('$name', async ({ unended, opening, held }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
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
          kind: unended.kind,
          product_key: 'transactional-email',
          capability_key:
            unended.kind === 'job' ? 'transactional-email/other-job' : null,
          surface: unended.surface,
          started_at: new Date('2026-11-20T12:00:00Z'),
          model: 'anthropic:claude-opus-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const holder = await findHoldingAttempt(runtime.db, scope, {
        kind: opening.kind,
        productKey: 'transactional-email',
        capabilityKey:
          opening.kind === 'job' ? 'transactional-email/send-an-email' : null,
        surface: opening.surface,
      });

      expect(holder).toBe(held ? row.id : undefined);
    });
  });
});
