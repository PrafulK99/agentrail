import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { endGenerating } from '../../src/modules/onboarding/index.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * A workspace on onboarding's generating step with one workflow per entry,
 * each with one version in the given status.
 */
async function generatingWorkspace(
  executor: DatabaseExecutor,
  statuses: readonly ('gating' | 'ready')[],
) {
  const graph = await insertActiveOrganizationGraph(executor);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  await executor
    .insertInto('onboarding')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      step: 'generating',
      started_by: graph.user.id,
      step_changed_by: graph.user.id,
    })
    .execute();
  const vault = await executor
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [index, status] of statuses.entries()) {
    const workflow = await executor
      .insertInto('workflows')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: 'mailer',
        capability_key: `capability-${index}`,
        title: `Workflow ${index}`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await executor
      .insertInto('workflow_versions')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        workflow_id: workflow.id,
        version: 1,
        content: JSON.stringify({ schemaVersion: 1 }),
        brand_vault_version_id: vault.id,
        product_start: 'test_account',
        status,
      })
      .execute();
  }
  return { scope } as const;
}

function rowOf(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('onboarding')
    .select(['step', 'failure_code'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
}

describe('endGenerating', () => {
  // Fails if someone makes Setup wait for gates again: a workspace whose
  // generation finished would stay on generating while a version is gating.
  it('ends onboarding while a version is still gating', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await generatingWorkspace(runtime.db, [
        'ready',
        'gating',
      ]);

      expect(
        await runtime.db
          .transaction()
          .execute((tx) => endGenerating(tx, scope)),
      ).toEqual({ kind: 'ended' });
      expect(await rowOf(runtime.db, scope)).toEqual({
        step: 'done',
        failure_code: null,
      });
    });
  });

  // Fails if someone lets a recorded failure block a finished generation
  // again, or keeps the failure on the row: the workspace would stay on
  // "could not be finished" after later generations succeeded.
  it('ends onboarding over a failure an earlier generation recorded, and clears it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await generatingWorkspace(runtime.db, ['ready']);
      await runtime.db
        .updateTable('onboarding')
        .set({ failure_code: 'generation_unavailable' })
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .execute();

      expect(
        await runtime.db
          .transaction()
          .execute((tx) => endGenerating(tx, scope)),
      ).toEqual({ kind: 'ended' });
      expect(await rowOf(runtime.db, scope)).toEqual({
        step: 'done',
        failure_code: null,
      });
    });
  });
});
