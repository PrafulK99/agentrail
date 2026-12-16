import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { isSetupDone } from '../../src/modules/feedback/repository.js';
import {
  createOnboardingService,
  endGenerating,
} from '../../src/modules/onboarding/index.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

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

// A response-only repair would leave feedback blocked and resurrect the old
// stage the next time the API starts with a publisher.
it.each(['researching', 'generating'] as const)(
  'persists completion of a stranded %s stage when setup is read',
  async (step) => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const graph = await insertActiveOrganizationGraph(db);
      const context = memberContextFor(graph);
      const scope = { orgId: context.orgId, workspaceId: graph.workspace.id };
      await db
        .insertInto('onboarding')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          step,
          started_by: graph.user.id,
          failure_code: null,
        })
        .execute();
      const done = {
        kind: 'state',
        state: { step: 'done', failed: false, readyNotice: false },
      };
      const setup = createOnboardingService({ database: db });
      expect(await setup.read(context, scope.workspaceId)).toEqual(done);
      expect(await isSetupDone(db, scope)).toBe(true);
      const restored = createOnboardingService({
        database: db,
        publisher: { publish: () => Promise.resolve() },
      });
      expect(await restored.read(context, scope.workspaceId)).toEqual(done);
    });
  },
);
