import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createGateService } from '../../src/modules/workflows/gate-service.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { insertQueuedRun } from '../support/simulation-builders.js';

type Status = 'gating' | 'ready' | 'needs_attention';

/**
 * A Mailer workspace on onboarding's generating step, with one workflow per
 * entry, each holding versions 1.. in the given statuses. Every row it
 * writes is returned.
 */
async function generatingWorkspace(
  executor: DatabaseExecutor,
  workflows: readonly (readonly Status[])[],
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
  const versions: string[][] = [];
  for (const [index, statuses] of workflows.entries()) {
    const workflow = await executor
      .insertInto('workflows')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: 'mailer',
        capability_key: `capability-${String(index)}`,
        title: `Workflow ${String(index)}`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const rows = await executor
      .insertInto('workflow_versions')
      .values(
        statuses.map((status, position) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          workflow_id: workflow.id,
          version: position + 1,
          content: JSON.stringify({ schemaVersion: 1 }),
          brand_vault_version_id: vault.id,
          product_start: 'test_account' as const,
          status,
          ...(status === 'needs_attention'
            ? {
                attention_reason: 'gate_failed' as const,
                status_reason: 'The do-nothing run read done.',
              }
            : {}),
        })),
      )
      .returning('id')
      .execute();
    versions.push(rows.map(({ id }) => id));
  }
  const { run } = await insertQueuedRun(executor, {
    ...scope,
    createdBy: graph.user.id,
  });
  return { scope, versions, runId: run.id, userId: graph.user.id } as const;
}

function readVersions(executor: DatabaseExecutor, ids: readonly string[]) {
  return executor
    .selectFrom('workflow_versions')
    .select(['id', 'status', 'attention_reason'])
    .where('id', 'in', ids)
    .orderBy('version')
    .execute();
}

function onboardingStep(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('onboarding')
    .select('step')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
}

describe('the gate verdict', () => {
  it('makes a version ready over every older one and leaves ending onboarding to generation', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      // "Send an email": v1 ready, v2 needed attention, v3 gating.
      // "Add a domain": v1 gating.
      const { scope, versions, runId } = await generatingWorkspace(db, [
        ['ready', 'needs_attention', 'gating'],
        ['gating'],
      ]);
      const [sendEmail = [], addDomain = []] = versions;
      const gates = createGateService({ database: db });

      // Fails if someone leaves an older version unsuperseded, or stops
      // telling the gates the version turned ready (the schedule tops the
      // queue up on it).
      expect(
        await gates.recordVerdict(scope, sendEmail[2]!, {
          kind: 'ready',
          shortest: { steps: 5, runId },
        }),
      ).toEqual({ kind: 'recorded', turnedReady: true });
      expect(await readVersions(db, sendEmail)).toEqual([
        {
          id: sendEmail[0],
          status: 'superseded',
          attention_reason: null,
        },
        {
          id: sendEmail[1],
          status: 'superseded',
          attention_reason: null,
        },
        {
          id: sendEmail[2],
          status: 'ready',
          attention_reason: null,
        },
      ]);

      // Fails if someone lets a gate verdict end onboarding again: a gate on
      // an Admin's own edit could then end Setup before any generation
      // finished. Only a finished generation ends it.
      expect(
        await gates.recordVerdict(scope, addDomain[0]!, {
          kind: 'needs_attention',
          reason: 'known_good_failed',
          statusReason:
            'Known-good run stopped at step 2 "Verify the domain": POST /domains/{id}/verify answered 404.',
        }),
      ).toEqual({ kind: 'recorded', turnedReady: false });
      expect(await onboardingStep(db, scope)).toEqual({ step: 'generating' });

      // Fails if someone keeps last week's sentence when this week's
      // known-good failed at a different step.
      await gates.recordVerdict(scope, addDomain[0]!, {
        kind: 'needs_attention',
        reason: 'known_good_failed',
        statusReason:
          'Known-good run stopped at step 1 "Add the domain": POST /domains answered 422.',
      });
      expect(
        await db
          .selectFrom('workflow_versions')
          .select('status_reason')
          .where('id', '=', addDomain[0]!)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status_reason:
          'Known-good run stopped at step 1 "Add the domain": POST /domains answered 422.',
      });

      // Fails if someone calls a ready version proven again newly ready,
      // topping the queue up every week.
      expect(
        await gates.recordVerdict(scope, sendEmail[2]!, {
          kind: 'ready',
          shortest: { steps: 3, runId },
        }),
      ).toEqual({ kind: 'recorded', turnedReady: false });
      expect(
        await db
          .selectFrom('audit_events')
          .select(['resource_id', 'metadata'])
          .where('action', '=', 'workflow_version.status_changed')
          .where('resource_id', '=', sendEmail[2]!)
          .execute(),
      ).toHaveLength(1);
    });
  }, 120_000);

  // Fails if someone turns a generated version ready beside a person's
  // version (decided 2026-11-21: a person's version stays in use until a
  // person edits again): the database refuses a second ready version, so
  // the verdict would never be stored and the version would stay gating.
  it('supersedes a generated version beside a person’s ready one instead of turning it ready', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      // v1 the person's, ready; v2 generated (from the docs), gating.
      const { scope, versions, runId, userId } = await generatingWorkspace(db, [
        ['ready', 'gating'],
      ]);
      const [person, generated] = versions[0]!;
      await db
        .updateTable('workflow_versions')
        .set({ created_by: userId })
        .where('id', '=', person!)
        .execute();
      expect(
        await createGateService({ database: db }).recordVerdict(
          scope,
          generated!,
          { kind: 'ready', shortest: { steps: 2, runId } },
        ),
      ).toEqual({ kind: 'recorded', turnedReady: false });
      expect(await readVersions(db, [person!, generated!])).toEqual([
        { id: person, status: 'ready', attention_reason: null },
        { id: generated, status: 'superseded', attention_reason: null },
      ]);
    });
  }, 120_000);
});
