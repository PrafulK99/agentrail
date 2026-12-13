import { readFileSync } from 'node:fs';

import type { WorkflowVersionStatus } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { listWorkflowsForCheckFile } from '../../../src/modules/pr-checks/repository.js';
import { versionInUseOf } from '../../../src/modules/workflows/repository.js';
import { versionInUse } from '../../../src/modules/workflows/version-in-use.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

// Captured version 1 content (C0's prod fixtures); the rule reads only the
// statuses and numbers, never the content.
const content = readFileSync(
  new URL(
    '../../../../../packages/contracts/test/fixtures/stored-workflow-content/acmebot-api-request.json',
    import.meta.url,
  ),
  'utf8',
);

/** A version's status, and `person` when a person wrote it. */
type Written =
  WorkflowVersionStatus | readonly [WorkflowVersionStatus, 'person'];

/** One workflow per entry, holding versions 1.. in the given statuses. */
async function workflowsWith(
  executor: DatabaseExecutor,
  workflows: readonly (readonly Written[])[],
) {
  const graph = await insertActiveOrganizationGraph(executor);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const vault = await executor
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const stored = [];
  for (const [index, statuses] of workflows.entries()) {
    const workflow = await executor
      .insertInto('workflows')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: 'acmebot',
        title: `Workflow ${String(index)}`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const versions = await executor
      .insertInto('workflow_versions')
      .values(
        statuses.map((written, position) => {
          const [status, by] =
            typeof written === 'string' ? [written, null] : written;
          return {
            created_by: by === null ? null : graph.user.id,
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            workflow_id: workflow.id,
            version: position + 1,
            content,
            brand_vault_version_id: vault.id,
            product_start: 'none' as const,
            status,
            ...(status === 'needs_attention'
              ? {
                  attention_reason: 'gate_failed' as const,
                  status_reason: 'The do-nothing run read done.',
                }
              : {}),
          };
        }),
      )
      .returning(['id', 'version', 'status', 'created_by as createdBy'])
      .execute();
    stored.push({ workflowId: workflow.id, versions });
  }
  return { scope, stored };
}

describe('the version in use', () => {
  // Fails if someone changes the order or the superseded filter in one of
  // the two forms and not the other: a reader on the SQL form would run a
  // version the services do not show (workflows LLD D11).
  it('is the same version read in SQL and from the rows', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, stored } = await workflowsWith(runtime.db, [
        ['ready', 'gating'],
        ['superseded', 'gating', 'needs_attention'],
        ['not_gated', 'gating'],
        ['superseded', 'needs_attention', 'superseded'],
        ['superseded', 'superseded'],
        // A person's version is never taken out of use by a generated one
        // written after it, ready or not (decided 2026-11-21).
        ['not_gated', ['gating', 'person'], 'gating'],
        [['gating', 'person'], 'ready'],
        // A person's edit still waits for its gate behind a ready version
        // written before it, as before.
        ['ready', ['gating', 'person']],
      ]);

      const rows = await runtime.db
        .selectFrom('workflows')
        .leftJoinLateral(
          (eb) =>
            versionInUseOf(eb, 'workflows').select('in_use.id').as('in_use'),
          (join) => join.onTrue(),
        )
        .select(['workflows.id as workflowId', 'in_use.id as versionId'])
        .where('workflows.org_id', '=', scope.orgId)
        .where('workflows.workspace_id', '=', scope.workspaceId)
        .execute();
      const inSql = new Map(rows.map((row) => [row.workflowId, row.versionId]));

      const picked = stored.map(({ workflowId, versions }) => ({
        workflowId,
        inSql: inSql.get(workflowId),
        fromRows: versionInUse(versions)?.id ?? null,
        version: versionInUse(versions)?.version ?? null,
      }));
      expect(picked.map(({ inSql, fromRows }) => inSql === fromRows)).toEqual([
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        true,
      ]);
      // The ready version over a newer one being gated; else the newest not
      // superseded; none when every version is superseded; a person's
      // version over a generated one written after it.
      expect(picked.map(({ version }) => version)).toEqual([
        1,
        3,
        2,
        2,
        null,
        2,
        1,
        1,
      ]);
    });
  });

  // Fails if someone puts the ready-only join back in PR checks: an entry
  // naming a workflow whose only version is still gating would resolve to
  // needs_attention, "the workflow has no version to run".
  it('gives a check file the workflows with a version in use', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, stored } = await workflowsWith(runtime.db, [
        ['gating'],
        ['superseded', 'superseded'],
      ]);
      const rows = await listWorkflowsForCheckFile(runtime.db, scope);
      const inUse = new Map(rows.map((row) => [row.id, row.inUse]));
      expect(stored.map(({ workflowId }) => inUse.get(workflowId))).toEqual([
        true,
        false,
      ]);
    });
  });
});
