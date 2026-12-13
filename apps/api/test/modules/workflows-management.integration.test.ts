import { isGettingStartedKey } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sql } from '@agentrail/db';
import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import {
  createSnapshotReader,
  writeBlobOnce,
} from '../../src/modules/brand-vaults/index.js';
import { versionKey } from '../../src/modules/brand-vaults/snapshot-reader.js';
import { productOf } from '../../src/modules/simulations/assignment-building.js';
import { seedRequests } from '../../src/modules/simulations/product-requests.js';
import { describe, expect, it } from 'vitest';
import type { WorkflowDefinitionRequest } from '@agentrail/contracts';
import { accessContextService } from '../../src/access/access-context-service.js';
import { createWorkflowManagementService } from '../../src/modules/workflows/management-service.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import {
  MAILER_FACT,
  mailerSnapshot,
  DBCLOUD,
  DBCLOUD_FACT,
  dbcloudSnapshot,
} from '../support/brand-vault-snapshots.js';
import { recordedSetupGenerationModel } from '../../src/adapters/models/recording-model.js';
import { createModelCallRecorder } from '../../src/modules/model-spend/index.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { seededStarter } from '../support/simulation-builders.js';

/** The surfaces people removed the job from, in this workspace. */
async function removedSurfaces(
  db: DatabaseExecutor,
  f: Awaited<ReturnType<typeof fixture>>,
) {
  const rows = await db
    .selectFrom('workflow_surfaces_removed')
    .select('surface')
    .where('org_id', '=', f.scope.orgId)
    .where('workspace_id', '=', f.scope.workspaceId)
    .orderBy('surface')
    .execute();
  return rows.map(({ surface }) => surface);
}

async function removalAudit(
  db: DatabaseExecutor,
  f: Awaited<ReturnType<typeof fixture>>,
  key: string,
) {
  return db
    .selectFrom('audit_events')
    .select(sql<string>`metadata->>'surface'`.as('surface'))
    .where('org_id', '=', f.scope.orgId)
    .where(sql<string>`metadata->>'workspaceId'`, '=', f.scope.workspaceId)
    .where('resource_ref', '=', key)
    .where('action', '=', 'workflow.surface_removed')
    .orderBy('surface')
    .execute();
}

/** The job added on the API only; the workflow added. */
async function addOnApi(f: Awaited<ReturnType<typeof fixture>>) {
  const { items } = await f.service.addJob(f.context, f.scope.workspaceId, {
    job: 'export the list of bounced emails',
    productKey: 'mailer',
    surfaces: ['api'],
  });
  return items[0]!.workflow;
}

async function fixture(
  runtime: Parameters<
    Parameters<typeof withApiDatabaseTestFixture>[0]
  >[0]['runtime'],
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const vault = await runtime.db
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await runtime.db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'product',
      key: 'mailer',
    })
    .execute();
  const context = accessContextService.requireAdmin(
    await accessContextService.requireOrganization(runtime.db, {
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
      authority: { externalAuthUserId: graph.user.external_auth_id },
      externalAuthOrgId: graph.organization.external_auth_id!,
      externalAuthSessionId: 'workflow-test',
      tokenId: 'workflow-test',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000),
    }),
  );
  const built = buildWorkflowContent(mailerSnapshot(), {
    title: 'Send an email',
    steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
    results: [
      {
        title: 'The email was accepted',
        confirmsStep: 1,
        confirmedBy: MAILER_FACT.sendApi,
        readBack: null,
        repoFile: null,
      },
    ],
    seeds: [],
    starter: 'nextjs',
    personFirst: [],
    overlayFiles: [],
  });
  const input: WorkflowDefinitionRequest & {
    content: (typeof built)['content'];
  } = {
    title: 'Send a transactional email',
    productKey: 'mailer',
    brandVaultVersionId: vault.id,
    content: built.content,
    starterRepositoryId: null,
    productStart: built.productStart,
    browser: built.browserSetup !== null,
  };
  const events: unknown[] = [];
  /** Set to fail every workflow send, as Inngest refusing it after the commit. */
  const sends = { fail: false };
  const goalQuestions: string[] = [];
  const service = createWorkflowManagementService({
    database: runtime.db,
    snapshots: {
      readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
      currentVersionId: () => Promise.resolve(vault.id),
    },
    publisher: {
      publish(event) {
        if (sends.fail)
          return Promise.reject(new Error('Inngest answered 500'));
        events.push(event);
        return Promise.resolve();
      },
    },
    attempts: {
      attemptRequested(request) {
        events.push({ name: 'brand-vault/attempts.requested', data: request });
        return Promise.resolve();
      },
    },
    // The goal writer's answer for "export the list of bounced emails",
    // recorded as production records it.
    goalModelFor: (attribution) =>
      recordedSetupGenerationModel(
        {
          provider: 'azure',
          ask: (question) => {
            goalQuestions.push(JSON.stringify(question));
            return Promise.resolve({
              finished: true,
              stopReason: 'stop',
              text: JSON.stringify({
                title: 'Export the list of bounced emails',
                outcome:
                  'A list of the emails Mailer could not deliver was exported.',
                starter: 'none',
              }),
              model: 'gpt-6-luna',
              requestId: 'req_goal',
              usage: {
                inputTokens: 1_000,
                outputTokens: 100,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              },
            });
          },
        },
        {
          record: createModelCallRecorder({ database: runtime.db }),
          attribution,
        },
      ),
  });
  return {
    graph,
    scope,
    context,
    input,
    service,
    events,
    sends,
    vault,
    goalQuestions,
  };
}

describe('workflow management', () => {
  // Fails if long keys are unbounded or the distinguishing suffix is lost.
  it('records distinct long jobs with a common prefix on the chosen surfaces', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const keys: string[] = [];
      for (const ending of ['current quarter', 'previous quarter']) {
        const { items } = await f.service.addJob(
          f.context,
          f.scope.workspaceId,
          {
            productKey: 'mailer',
            surfaces: ['api'],
            job:
              'Export the bounced emails and their delivery details '.repeat(
                8,
              ) + ending,
          },
        );
        const key = items[0]!.workflow.capabilityKey!;
        expect(key.length).toBeLessThanOrEqual(255);
        keys.push(key);
        const removed = await runtime.db
          .selectFrom('workflow_surfaces_removed')
          .select('surface')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('capability_key', '=', key)
          .orderBy('surface')
          .execute();
        expect(removed).toEqual([
          { surface: 'cli' },
          { surface: 'mcp_server' },
        ]);
        expect(await removalAudit(runtime.db, f, key)).toEqual(removed);
      }
      expect(keys[0]).not.toBe(keys[1]);
    });
  });

  // Fails if audit references cannot hold the original key on either removal path.
  it('retains a legacy long job key when moving then archiving a workflow', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const workflow = await addOnApi(f);
      const key = 'mailer/'.padEnd(350, 'x');
      await runtime.db
        .updateTable('workflows')
        .set({ capability_key: key })
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('id', '=', workflow.id)
        .executeTakeFirstOrThrow();
      const params = {
        workspaceId: f.scope.workspaceId,
        workflowId: workflow.id,
      };
      await f.service.changeSurface(f.context, params, { surface: 'cli' });
      await f.service.archive(f.context, params);
      expect(await removalAudit(runtime.db, f, key)).toEqual([
        { surface: 'api' },
        { surface: 'cli' },
      ]);
    });
  });
  // Fails if the page boundary rounds PostgreSQL microseconds down to Date milliseconds.
  it('pages generated batches once each even when the cursor workflow is archived', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const rows = await runtime.db
        .insertInto('workflows')
        .values(
          ['Email receipt', 'Email welcome', 'Email reminder'].map((title) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            title,
            product_key: 'mailer',
            created_by: f.graph.user.id,
            created_at: sql<Date>`'2026-11-05T10:00:00.123456Z'::timestamptz`,
          })),
        )
        .returning('id')
        .execute();
      // Listed once it has a version in use (workflows LLD D11).
      const vault = await runtime.db
        .insertInto('brand_vault_versions')
        .values({ org_id: f.scope.orgId, workspace_id: f.scope.workspaceId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('workflow_versions')
        .values(
          rows.map((row) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            workflow_id: row.id,
            version: 1,
            content: JSON.stringify(f.input.content),
            brand_vault_version_id: vault.id,
            product_start: 'none' as const,
            status: 'ready' as const,
          })),
        )
        .execute();
      const expected = rows.map((row) => row.id).sort();
      const first = await f.service.list(f.context, f.scope.workspaceId, {
        limit: 1,
      });
      expect(first.items.map((row) => row.id)).toEqual(expected.slice(0, 1));
      await f.service.archive(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: first.items[0]!.id,
      });
      const second = await f.service.list(f.context, f.scope.workspaceId, {
        limit: 1,
        cursor: first.nextCursor!,
      });
      expect(second.items.map((row) => row.id)).toEqual(expected.slice(1, 2));
      const third = await f.service.list(f.context, f.scope.workspaceId, {
        limit: 1,
        cursor: second.nextCursor!,
      });
      expect(third.items.map((row) => row.id)).toEqual(expected.slice(2));
      expect(third.nextCursor).toBeNull();
    });
  });
  // Fails if a list facet is ignored, applied to its own count, or counted
  // after pagination, or if another workspace contributes rows or attempts.
  it('filters workflow rows and counts the other choices before paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { db } = runtime;
      const f = await fixture(runtime);
      const sibling = await workspaceBuilder({
        orgId: f.scope.orgId,
        createdBy: f.graph.user.id,
      }).insert(db);
      const siblingVault = await db
        .insertInto('brand_vault_versions')
        .values({ org_id: f.scope.orgId, workspace_id: sibling.id })
        .returning('id')
        .executeTakeFirstOrThrow();

      async function seed(
        name: string,
        product: string,
        surface: 'api' | 'cli',
        paused: boolean,
        result: 'done' | 'located' | null,
        workspaceId = f.scope.workspaceId,
      ) {
        const scope = { org_id: f.scope.orgId, workspace_id: workspaceId };
        const row = await db
          .insertInto('workflows')
          .values({
            ...scope,
            title: name,
            product_key: product,
            surface,
            capability_key: name,
            paused_at: paused ? new Date() : null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('workflow_versions')
          .values({
            ...scope,
            workflow_id: row.id,
            version: 1,
            content: JSON.stringify(f.input.content),
            brand_vault_version_id:
              workspaceId === sibling.id ? siblingVault.id : f.vault.id,
            product_start: 'none',
            status: 'ready',
          })
          .execute();
        if (result !== null) {
          const at = new Date();
          await db
            .insertInto('brand_attempts')
            .values({
              ...scope,
              kind: 'job',
              model: 'test-model',
              product_key: product,
              capability_key: name,
              surface,
              result,
              started_at: at,
              ended_at: at,
            })
            .execute();
        }
        return row.id;
      }

      const firstId = await seed(
        'Send welcome',
        'mailer',
        'api',
        false,
        'done',
      );
      const secondId = await seed(
        'Send receipt',
        'mailer',
        'api',
        false,
        'done',
      );
      await seed('Send digest', 'postmark', 'api', false, 'done');
      await seed('Export contacts', 'mailer', 'cli', false, 'done');
      const untried = await seed('Send alert', 'mailer', 'api', false, null);
      await seed('Send report', 'mailer', 'api', true, 'done');
      await seed('Send alert', 'mailer', 'api', false, 'done', sibling.id);
      await seed('Send welcome', 'mailer', 'api', false, 'located', sibling.id);
      await seed('Export events', 'postmark', 'api', false, 'done');

      const list = (query: Parameters<typeof f.service.list>[2]) =>
        f.service.list(f.context, f.scope.workspaceId, query);
      const filters = {
        q: 'send',
        productKey: 'mailer',
        product: 'mailer',
        surface: 'api',
        lastAttempt: 'done',
        status: 'active',
        limit: 1,
      } as const;
      const first = await list(filters);
      expect(first.items.map(({ id }) => id)).toEqual([firstId]);
      expect(first.counts).toMatchObject({
        product: { mailer: 2, postmark: 1 },
        surface: { api: 2, cli: 1 },
        lastAttempt: { done: 2, none: 1 },
        status: { active: 2, paused: 1 },
      });
      expect(first.nextCursor).not.toBeNull();
      const second = await list({ ...filters, cursor: first.nextCursor! });
      expect(second.items.map(({ id }) => id)).toEqual([secondId]);
      expect(second.nextCursor).toBeNull();
      expect(second.counts).toEqual(first.counts);
      expect(
        (await list({ ...filters, lastAttempt: 'none' })).items.map(
          ({ id }) => id,
        ),
      ).toEqual([untried]);
    });
  });

  // Fails if someone puts the ready-only filter back: a workflow being
  // checked, or whose check failed, has a version in use and is listed with
  // it (workflows LLD D11); one whose every version is superseded is not.
  it('lists a workflow while it has a version in use', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const created = await f.service.create(
        f.context,
        f.scope.workspaceId,
        f.input,
      );
      const listed = async () =>
        (
          await f.service.list(f.context, f.scope.workspaceId, { limit: 50 })
        ).items.map(({ id }) => id);
      const setStatus = (status: 'needs_attention' | 'superseded') =>
        runtime.db
          .updateTable('workflow_versions')
          .set({
            status,
            attention_reason:
              status === 'needs_attention' ? 'known_good_failed' : null,
            status_reason:
              status === 'needs_attention'
                ? 'Known-good run stopped at step 1 "Send the email".'
                : null,
          })
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('id', '=', created.versions[0]!.id)
          .execute();

      expect(await listed()).toEqual([created.id]);
      await setStatus('needs_attention');
      expect(await listed()).toEqual([created.id]);
      await setStatus('superseded');
      expect(await listed()).toEqual([]);
    });
  });
  // Fails if an edit of the shown (ready) definition takes its starting files
  // from a newer version whose check failed, which the screen hides
  // (2026-11-16): the edit would run the failed version's files.
  it("keeps the shown definition's starting files when a newer version failed its check", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const starter = await seededStarter(runtime.db);
      const first = await f.service.create(f.context, f.scope.workspaceId, {
        ...f.input,
        starterRepositoryId: starter.id,
      });
      const v1 = first.versions[0]!;
      const shownFiles = 'workflows/shown/overlay.tar';
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready', overlay_files_key: shownFiles })
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('id', '=', v1.id)
        .execute();
      await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: first.id,
          version: 2,
          content: JSON.stringify(f.input.content),
          brand_vault_version_id: v1.brandVaultVersionId,
          starter_repository_id: starter.id,
          starter_revision: starter.ref,
          overlay_files_key: 'workflows/failed/overlay.tar',
          product_start: 'none',
          status: 'needs_attention',
          attention_reason: 'known_good_failed',
          status_reason: 'Known-good run stopped at step 1.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      await f.service.update(
        f.context,
        { workspaceId: f.scope.workspaceId, workflowId: first.id },
        {
          ...f.input,
          starterRepositoryId: starter.id,
          // The edit is made from the version shown, the one in use.
          baseVersionId: v1.id,
        },
      );

      const saved = await runtime.db
        .selectFrom('workflow_versions')
        .select('overlay_files_key')
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('workflow_id', '=', first.id)
        .where('version', '=', 3)
        .executeTakeFirstOrThrow();
      expect(saved.overlay_files_key).toBe(shownFiles);
    });
  });
  // Fails if empty preparation bypasses product membership in the selected immutable snapshot.
  it('refuses a live product absent from the chosen snapshot on create and edit', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const first = await f.service.create(
        f.context,
        f.scope.workspaceId,
        f.input,
      );
      const otherVault = await runtime.db
        .insertInto('brand_vault_versions')
        .values({ org_id: f.scope.orgId, workspace_id: f.scope.workspaceId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const service = createWorkflowManagementService({
        database: runtime.db,
        snapshots: {
          readVaultSnapshot: () => Promise.resolve(dbcloudSnapshot()),
          currentVersionId: () => Promise.resolve(otherVault.id),
        },
        publisher: {
          publish: (event) => {
            f.events.push(event);
            return Promise.resolve();
          },
        },
      });
      const request = { ...f.input, brandVaultVersionId: otherVault.id };
      const outcomes = await Promise.allSettled([
        service.create(f.context, f.scope.workspaceId, request),
        service.update(
          f.context,
          {
            workspaceId: f.scope.workspaceId,
            workflowId: first.id,
          },
          { ...request, baseVersionId: first.versions[0]!.id },
        ),
      ]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual([
        'rejected',
        'rejected',
      ]);
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected')
          expect(outcome.reason).toMatchObject({
            code: 'NOT_FOUND',
            message:
              'This product does not exist or you do not have access to it.',
          });
      }
      expect(
        await runtime.db
          .selectFrom('workflows')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toHaveLength(1);
      expect(
        await runtime.db
          .selectFrom('workflow_versions')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toHaveLength(1);
      expect(f.events).toHaveLength(1);
    });
  });
  // Fails if an edit overwrites v1, makes its unproven replacement the one
  // in use, shows the version being checked, or accepts an edit of a
  // version the person never saw.
  it('keeps the ready definition in use and shown while a new one is checked, and refuses an edit of one not shown', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const first = await f.service.create(
        f.context,
        f.scope.workspaceId,
        f.input,
      );
      const v1 = first.versions[0]!;
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', v1.id)
        .execute();
      const updated = await f.service.update(
        f.context,
        { workspaceId: f.scope.workspaceId, workflowId: first.id },
        {
          ...f.input,
          title: 'Send an onboarding email',
          baseVersionId: v1.id,
          content: {
            ...f.input.content,
            steps: f.input.content.steps.map((step) => ({
              ...step,
              title: 'Send the onboarding email',
            })),
          },
        },
      );
      expect(updated.currentVersion?.id).toBe(v1.id);
      const listWhileChecking = await f.service.list(
        f.context,
        f.scope.workspaceId,
        { limit: 50 },
      );
      expect(listWhileChecking.items[0]?.currentVersion?.id).toBe(v1.id);

      // The version being checked is not shown until it is in use.
      expect(updated.versions.map((v) => [v.version, v.inUse])).toEqual([
        [1, true],
      ]);
      const checking = await runtime.db
        .selectFrom('workflow_versions')
        .select('id')
        .where('workflow_id', '=', first.id)
        .where('version', '=', 2)
        .executeTakeFirstOrThrow();
      await expect(
        f.service.update(
          f.context,
          { workspaceId: f.scope.workspaceId, workflowId: first.id },
          { ...f.input, baseVersionId: checking.id },
        ),
      ).rejects.toThrow('newer definition');
      expect(f.events).toHaveLength(2);
      await runtime.db.transaction().execute(async (tx) => {
        await tx
          .updateTable('workflow_versions')
          .set({ status: 'superseded' })
          .where('id', '=', v1.id)
          .execute();
        await tx
          .updateTable('workflow_versions')
          .set({ status: 'ready' })
          .where('id', '=', checking.id)
          .execute();
      });
      const completed = await f.service.list(f.context, f.scope.workspaceId, {
        limit: 50,
      });
      expect(completed.items[0]?.currentVersion?.id).toBe(checking.id);
    });
  });
  // Fails if tenant selectors bypass resolved workspace scope or a stale Admin context authorizes a write.
  it('refuses another workspace and rechecks Admin membership before mutations', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const first = await f.service.create(
        f.context,
        f.scope.workspaceId,
        f.input,
      );
      const other = await insertActiveOrganizationGraph(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: f.scope.orgId,
        createdBy: f.graph.user.id,
      }).insert(runtime.db);
      await expect(
        f.service.get(f.context, {
          workspaceId: sibling.id,
          workflowId: first.id,
        }),
      ).rejects.toThrow();

      await expect(
        f.service.get(f.context, {
          workspaceId: other.workspace.id,
          workflowId: first.id,
        }),
      ).rejects.toThrow();
      await expect(
        f.service.get(f.context, {
          workspaceId: f.scope.workspaceId,
          workflowId: other.workspace.id,
        }),
      ).rejects.toThrow();
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('org_id', '=', f.scope.orgId)
        .where('user_id', '=', f.graph.user.id)
        .execute();
      await expect(
        f.service.archive(f.context, {
          workspaceId: f.scope.workspaceId,
          workflowId: first.id,
        }),
      ).rejects.toThrow();
      expect(
        (
          await f.service.get(f.context, {
            workspaceId: f.scope.workspaceId,
            workflowId: first.id,
          })
        ).id,
      ).toBe(first.id);
    });
  });
  // Fails if archiving a workflow leaves its scenarios runnable or removes the frozen definitions.
  it('archives linked scenarios and retains immutable definitions and their saved asks', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const first = await f.service.create(
        f.context,
        f.scope.workspaceId,
        f.input,
      );
      const topic = await runtime.db
        .insertInto('topics')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          name: 'Transactional email',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: first.id,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'named',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const ask = 'Use Mailer to send a welcome email to a new customer.';
      await runtime.db
        .insertInto('scenario_versions')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          scenario_id: scenario.id,
          version: 1,
          ask_text: ask,
          created_by: f.graph.user.id,
        })
        .execute();
      const detail = await f.service.get(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: first.id,
      });
      expect(detail.scenarios.map((scenario) => scenario.ask)).toEqual([ask]);
      await f.service.archive(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: first.id,
      });
      expect(
        await runtime.db
          .selectFrom('scenarios')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('workflow_id', '=', first.id)
          .where('deleted_at', 'is', null)
          .execute(),
      ).toEqual([]);
      expect(
        await runtime.db
          .selectFrom('workflow_versions')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('workflow_id', '=', first.id)
          .execute(),
      ).toHaveLength(1);
      expect(
        (await f.service.list(f.context, f.scope.workspaceId, { limit: 50 }))
          .items,
      ).toEqual([]);
    });
  });
  // Fails if preparation stores capability-operation ids, borrows current facts for an older definition, or omits company surfaces when offering or preserving seeds.
  it('renders a saved editor seed from its selected old snapshot while newer live operations exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const root = await mkdtemp(join(tmpdir(), 'workflow-options-'));
      try {
        const store = await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('workflow-options'),
          rootDirectory: root,
        });
        const oldId = f.input.brandVaultVersionId;
        // The operation is captured Dbcloud evidence; the base_url fact is synthetic because this fixture previously needed only the host.
        const older = {
          ...dbcloudSnapshot(),
          workspaceId: f.scope.workspaceId,
          versionId: oldId,
        };
        older.products = older.products.map((product) => ({
          ...product,
          surfaces: product.surfaces.map((surface) => ({
            ...surface,
            facts: {
              ...surface.facts,
              base_url: [
                {
                  id: 'ac1975ea-e682-48f9-8011-b745e1f50fde',
                  status: 'accepted' as const,
                  value: {
                    url: 'https://api.dbcloud.example',
                    environment: 'live' as const,
                  },
                },
              ],
            },
          })),
        }));
        // Synthetic shared company API: every company product can prepare its own organization.
        const companyOperationId = 'a7a196e1-2115-40e1-96e8-2478de1878e0';
        older.company.surfaces.push({
          kind: 'api',
          key: 'api.dbcloud.example/company',
          facts: {
            base_url: [
              {
                id: 'd2bf6a1c-e470-4497-9aab-22a119e6cd3a',
                status: 'accepted',
                value: {
                  url: 'https://api.dbcloud.example',
                  environment: 'live',
                },
              },
            ],
            auth_scheme: [
              {
                id: '2e11145f-804d-45e0-87a8-564b0112d058',
                status: 'accepted',
                value: { scheme: 'Bearer' },
              },
            ],
            api_operation: [
              {
                id: companyOperationId,
                status: 'accepted',
                value: {
                  method: 'POST',
                  path: '/v1/organizations',
                  responses: {},
                },
              },
            ],
          },
        });
        // Both products belong to this synthetic workspace; the Dbcloud operation must not bind to Mailer.
        older.products.push(...mailerSnapshot().products);
        const newerRow = await runtime.db
          .insertInto('brand_vault_versions')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            created_at: new Date(Date.now() + 1000),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const newerOperationId = 'f86f883a-f13d-4d37-ab60-42f46742336a';
        const newer = {
          ...older,
          versionId: newerRow.id,
          products: older.products.map((product) => ({
            ...product,
            surfaces: product.surfaces.map((surface) => ({
              ...surface,
              facts: {
                ...surface.facts,
                api_operation: (surface.facts.api_operation ?? []).map(
                  (fact) =>
                    fact.id === DBCLOUD_FACT.createDescription
                      ? {
                          ...fact,
                          id: newerOperationId,
                          value: { ...fact.value, path: '/v2/projects' },
                        }
                      : fact,
                ),
              },
            })),
          })),
        };
        await writeBlobOnce(store, {
          key: versionKey(f.scope.workspaceId, oldId),
          body: Buffer.from(JSON.stringify(older)),
          mediaType: 'application/json',
        });
        await writeBlobOnce(store, {
          key: versionKey(f.scope.workspaceId, newerRow.id),
          body: Buffer.from(JSON.stringify(newer)),
          mediaType: 'application/json',
        });
        await runtime.db
          .insertInto('brand_entities')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            kind: 'product',
            key: DBCLOUD.product.key,
          })
          .execute();
        const surface = await runtime.db
          .insertInto('brand_entities')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            kind: 'api',
            key: DBCLOUD.api.key,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await runtime.db
          .insertInto('brand_facts')
          .values({
            id: newerOperationId,
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            entity_id: surface.id,
            attribute: 'api_operation',
            value: JSON.stringify({
              method: 'POST',
              path: '/v2/projects',
              responses: {},
            }),
            value_entity_id: null,
            status: 'live',
            status_changed_at: new Date(),
            status_changed_by: f.graph.user.id,
          })
          .execute();
        const snapshots = createSnapshotReader({ database: runtime.db, store });
        const service = createWorkflowManagementService({
          database: runtime.db,
          snapshots,
          publisher: { publish: () => Promise.resolve() },
        });
        const content = buildWorkflowContent(older, {
          title: 'Create a Dbcloud project',
          steps: [
            {
              title: 'Create the project',
              facts: [DBCLOUD_FACT.createOperation],
            },
          ],
          results: [
            {
              title: 'The project is accepted',
              confirmsStep: 1,
              confirmedBy: DBCLOUD_FACT.createOperation,
              readBack: null,
              repoFile: null,
            },
          ],
          seeds: [],
          starter: 'nextjs',
          personFirst: [],
          overlayFiles: [],
        }).content;
        const original = await service.create(f.context, f.scope.workspaceId, {
          ...f.input,
          title: 'Create a Dbcloud project',
          productKey: DBCLOUD.product.key,
          content,
        });
        const originalVersion = original.versions[0]!;
        const choices = await service.options(
          f.context,
          f.scope.workspaceId,
          originalVersion.brandVaultVersionId,
        );
        const operation = choices.preparationOperations.find(
          (choice) =>
            choice.productKey === DBCLOUD.product.key &&
            choice.label === 'POST /v1/projects',
        );
        expect(operation?.id).toBe(DBCLOUD_FACT.createDescription);
        expect(choices.preparationOperations).toContainEqual({
          productKey: DBCLOUD.product.key,
          id: companyOperationId,
          label: 'POST /v1/organizations',
        });

        expect(choices.facts.map((fact) => fact.id)).toContain(
          DBCLOUD_FACT.createOperation,
        );
        expect(
          choices.preparationOperations.map((choice) => choice.id),
        ).not.toContain(DBCLOUD_FACT.createOperation);
        const saved = await service.update(
          f.context,
          { workspaceId: f.scope.workspaceId, workflowId: original.id },
          {
            ...f.input,
            baseVersionId: originalVersion.id,
            brandVaultVersionId: originalVersion.brandVaultVersionId,
            title: 'Create a Dbcloud project',
            productKey: DBCLOUD.product.key,
            productStart: 'seeded',
            content: {
              ...content,
              seed: [
                {
                  key: 'prepare-project',
                  operation: operation!.id,
                  body: { name: 'before-run' },
                },
                {
                  key: 'prepare-organization',
                  operation: companyOperationId,
                  body: { name: 'prepared-organization' },
                },
              ],
            },
          },
        );
        const definition = saved.versions[0]!;
        const selected = await snapshots.readVaultSnapshot(
          f.scope,
          definition.brandVaultVersionId,
        );
        const product = productOf(selected, DBCLOUD.product.key)!;
        expect(
          seedRequests({
            seed: definition.content.seed,
            surfaces: product.surfaces,
            placeholder: 'test-placeholder',
          }),
        ).toEqual([
          {
            method: 'POST',
            url: 'https://api.dbcloud.example/v1/projects',
            headers: {
              authorization: 'Bearer test-placeholder',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'before-run' }),
          },
          {
            method: 'POST',
            url: 'https://api.dbcloud.example/v1/organizations',
            headers: {
              authorization: 'Bearer test-placeholder',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'prepared-organization' }),
          },
        ]);
        const renamed = await service.update(
          f.context,
          { workspaceId: f.scope.workspaceId, workflowId: original.id },
          {
            ...f.input,
            title: 'Create a prepared Dbcloud project',
            productKey: DBCLOUD.product.key,
            baseVersionId: definition.id,
            brandVaultVersionId: definition.brandVaultVersionId,
            productStart: 'seeded',
            content: definition.content,
          },
        );
        expect(renamed.title).toBe('Create a prepared Dbcloud project');
        expect(renamed.versions[0]!.content).toEqual(definition.content);
        expect(renamed.versions[0]!.brandVaultVersionId).toBe(oldId);
        const latest = await service.options(f.context, f.scope.workspaceId);
        expect(latest.brandVaultVersionId).toBe(newerRow.id);
        expect(latest.preparationOperations).toContainEqual({
          productKey: DBCLOUD.product.key,
          id: newerOperationId,
          label: 'POST /v2/projects',
        });
        expect(definition.brandVaultVersionId).toBe(oldId);
        await expect(
          service.create(f.context, f.scope.workspaceId, {
            ...f.input,
            productStart: 'seeded',
            content: { ...f.input.content, seed: definition.content.seed },
          }),
        ).rejects.toThrow(
          'Prepared data uses an operation outside the selected product and Brand Vault version.',
        );
        expect(
          await runtime.db
            .selectFrom('workflows')
            .select('id')
            .where('org_id', '=', f.scope.orgId)
            .where('workspace_id', '=', f.scope.workspaceId)
            .execute(),
        ).toHaveLength(1);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  // Fails if someone stores a sentence's workflow without its goal, gates a
  // version with no steps, forgets to ask for a surface's attempt, makes one
  // workflow for several surfaces, ignores the surfaces the person unticked,
  // stores the goal as the person's version, leaves the company's or the
  // line's own name out of the goal writer's question, forgets an unticked
  // surface,
  // keeps it removed once the person adds it by hand, removes a surface the
  // person unticked where the job already has a workflow,
  // adds the same job on the same surface twice, accepts a surface the
  // product does not have, or asks the goal writer through a model that
  // records its spend outside the workspace.
  it('adds a job from one sentence as a goal on each chosen surface, asks for each attempt, and returns the ones that exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const job = 'export the list of bounced emails';
      const { items } = await f.service.addJob(f.context, f.scope.workspaceId, {
        job,
        productKey: 'mailer',
        surfaces: ['api', 'cli'],
      });
      expect(
        items.map(({ workflow, added }) => [workflow.surface, added]),
      ).toEqual([
        ['api', true],
        ['cli', true],
      ]);
      const added = items[0]!.workflow;
      expect(added).toMatchObject({
        title: 'Export the list of bounced emails',
        capabilityKey: 'mailer/export-the-list-of-bounced-emails',
        lastAttempt: null,
      });
      // The goal writer is told the company and the line by their own
      // names, so the outcome spells them as the Brand Vault does.
      expect(f.goalQuestions[0]).toContain('<company>Mailer</company>');
      expect(f.goalQuestions[0]).toContain('<line>Mailer:');
      expect(
        await runtime.db
          .selectFrom('model_spend')
          .select(['feature', 'source', 'resource_type', 'call_id'])
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toEqual([
        {
          feature: 'workflow_generation',
          source: 'question',
          resource_type: null,
          call_id: 'azure:req_goal',
        },
      ]);
      expect(added.versions).toHaveLength(1);
      expect(added.versions[0]).toMatchObject({
        inUse: true,
        job,
        outcome: 'A list of the emails Mailer could not deliver was exported.',
      });
      const row = await runtime.db
        .selectFrom('workflow_versions')
        .select(['status', 'basis', 'created_by'])
        .where('id', '=', added.versions[0]!.id)
        .executeTakeFirstOrThrow();
      // The goal writer's, not the person's: a person's version would keep
      // the attempt's steps out of use for good.
      expect(row).toEqual({
        status: 'not_gated',
        basis: 'goal_only',
        created_by: null,
      });
      expect(
        f.events.map((event) => {
          const { name, data } = event as {
            name: string;
            data: { scope?: { surface: string } };
          };
          return data.scope === undefined
            ? name
            : `${name} ${data.scope.surface}`;
        }),
      ).toEqual([
        'brand-vault/attempts.requested api',
        'workflows/generation.requested',
        'workflows/version.ready',
        'brand-vault/attempts.requested cli',
        'workflows/generation.requested',
        'workflows/version.ready',
      ]);
      expect(f.events[0]).toMatchObject({
        data: {
          reason: 'workflow_added',
          scope: {
            kind: 'job',
            productKey: 'mailer',
            capabilityKey: 'mailer/export-the-list-of-bounced-emails',
            surface: 'api',
          },
        },
      });

      // The unticked surface is remembered, so the mix does not add it back.
      expect(await removedSurfaces(runtime.db, f)).toEqual(['mcp_server']);

      // No surfaces: every surface Mailer has; the two that exist come back,
      // and adding the job on the unticked one by hand clears it.
      f.events.length = 0;
      const again = await f.service.addJob(f.context, f.scope.workspaceId, {
        job,
        productKey: 'mailer',
      });
      expect(
        again.items.map(({ workflow, added }) => [
          workflow.surface,
          workflow.id,
          added,
        ]),
      ).toEqual([
        ['api', added.id, false],
        ['mcp_server', expect.any(String), true],
        ['cli', items[1]!.workflow.id, false],
      ]);
      // The added surface's three sends, and the two that were there asked
      // again under their versions' ids while no attempt has ended.
      expect(f.events).toHaveLength(9);
      expect(await removedSurfaces(runtime.db, f)).toEqual([]);

      // Unticking a surface where the job already has a workflow keeps it:
      // it declines a new one, it does not remove that one.
      await f.service.addJob(f.context, f.scope.workspaceId, {
        job,
        productKey: 'mailer',
        surfaces: ['api'],
      });
      expect(await removedSurfaces(runtime.db, f)).toEqual([]);

      // Explicit surfaces absent from the Brand Vault are accepted directly.
      const webApp = await f.service.addJob(f.context, f.scope.workspaceId, {
        job,
        productKey: 'mailer',
        surfaces: ['web_app'],
      });
      expect(webApp.items).toHaveLength(1);
      expect(webApp.items[0]?.added).toBe(true);
      expect(webApp.items[0]?.workflow.surface).toBe('web_app');
      expect(webApp.items[0]?.workflow.versions[0]?.browser).toBe(true);
    });
  });

  // Fails if someone drops the second send on a retry: an add whose sends
  // failed after its commit would leave its job never attempted and its
  // asks never written, while the retry answers that the job was there.
  // Also fails if the ids stop being the version's (Inngest could not drop
  // a repeat), or if the job is asked for again once an attempt has ended.
  it('asks again for the work of a job an add left undone when its sends failed after the commit', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      f.sends.fail = true;
      await expect(addOnApi(f)).rejects.toThrow('Inngest answered 500');
      f.sends.fail = false;
      f.events.length = 0;

      const { items } = await f.service.addJob(f.context, f.scope.workspaceId, {
        job: 'export the list of bounced emails',
        productKey: 'mailer',
        surfaces: ['api'],
      });
      expect(items.map(({ added }) => added)).toEqual([false]);
      const versionId = items[0]!.workflow.versions[0]!.id;
      expect(f.events).toMatchObject([
        {
          name: 'brand-vault/attempts.requested',
          data: {
            id: `attempts-job-${versionId}`,
            scope: { kind: 'job', surface: 'api' },
          },
        },
        {
          id: `generation-job-${versionId}`,
          name: 'workflows/generation.requested',
          data: { workflowId: items[0]!.workflow.id },
        },
        {
          id: `version-ready-${versionId}`,
          name: 'workflows/version.ready',
          data: { workflowVersionId: versionId },
        },
      ]);

      // Once an attempt of the job has ended, its work is no longer undone.
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          kind: 'job',
          model: 'claude-opus-5-5',
          product_key: 'mailer',
          capability_key: 'mailer/export-the-list-of-bounced-emails',
          surface: 'api',
          started_at: new Date('2026-11-21T06:00:00Z'),
          ended_at: new Date('2026-11-21T06:00:00Z'),
          result: 'stopped',
          stopped_by: 'Exports need the Pro plan.',
        })
        .execute();
      f.events.length = 0;
      await addOnApi(f);
      expect(f.events).toEqual([]);
    });
  });

  // Fails if someone drops the second send on a retried move: a move whose
  // sends failed after its commit would leave the job never tried on its new
  // surface, while the retry answers that it is already there.
  it('asks again for the work of a move left undone when its sends failed after the commit', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const added = await addOnApi(f);
      const params = { workspaceId: f.scope.workspaceId, workflowId: added.id };
      f.sends.fail = true;
      await expect(
        f.service.changeSurface(f.context, params, { surface: 'cli' }),
      ).rejects.toThrow('Inngest answered 500');
      f.sends.fail = false;
      f.events.length = 0;

      const moved = await f.service.changeSurface(f.context, params, {
        surface: 'cli',
      });
      expect(moved.surface).toBe('cli');
      const versionId = moved.versions[0]!.id;
      expect(f.events).toMatchObject([
        {
          name: 'brand-vault/attempts.requested',
          data: {
            id: `attempts-job-${versionId}`,
            scope: { kind: 'job', surface: 'cli' },
          },
        },
        {
          id: `generation-job-${versionId}`,
          name: 'workflows/generation.requested',
        },
        {
          id: `version-ready-${versionId}`,
          name: 'workflows/version.ready',
          data: { workflowVersionId: versionId },
        },
      ]);
    });
  });

  // Fails if a move keeps the old surface's steps in use, leaves the moved
  // workflow generation's (the mix would never attempt or place it), keeps
  // generation's asks worded for the old surface (a catalogue rewire is not a
  // person's save), deletes a person's asks, stores the new
  // goal as the person's (its attempt's steps could never be used), keeps
  // showing the old surface's last attempt, forgets to try the job on the
  // new surface, lets the mix add the job back on the old one, or moves it
  // onto a surface where the job already has a workflow, leaves no audit
  // fact of who removed the job from which surface, or moves Getting started.
  it('moves a workflow to another surface as a goal there, and remembers the old surface as removed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const added = await addOnApi(f);
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          kind: 'job',
          model: 'claude-opus-5-5',
          product_key: 'mailer',
          capability_key: 'mailer/export-the-list-of-bounced-emails',
          surface: 'api',
          started_at: new Date('2026-11-21T06:00:00Z'),
          ended_at: new Date('2026-11-21T06:00:00Z'),
          result: 'stopped',
          stopped_by: 'Exports need the Pro plan.',
        })
        .execute();
      // As generation wrote it, with an ask worded for the API.
      await runtime.db
        .updateTable('workflows')
        .set({ created_by: null })
        .where('id', '=', added.id)
        .execute();
      const topic = await runtime.db
        .insertInto('topics')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          name: 'Transactional email',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const ask = await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: added.id,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'named',
          created_by: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // The catalogue rewiring a retired model onto it names no person: the
      // ask is still generation's, and goes.
      await runtime.db
        .insertInto('audit_events')
        .values({
          org_id: f.scope.orgId,
          action: 'scenario.updated',
          actor_type: 'system',
          actor_ref: 'simulation-catalogue',
          authority_user_id: null,
          authentication_mode: 'system',
          resource_type: 'scenario',
          resource_id: ask.id,
        })
        .execute();
      // A person's own ask, and a generated one saved for a person by their
      // agent: both stay.
      const personAsk = await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: added.id,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'not_named',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const savedAsk = await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: added.id,
          product_key: 'mailer',
          topic_id: topic.id,
          kind: 'not_named',
          created_by: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('audit_events')
        .values({
          org_id: f.scope.orgId,
          action: 'scenario.updated',
          // Saved for the person by their agent: theirs all the same.
          actor_type: 'agent',
          actor_ref: 'claude-code',
          authority_user_id: f.graph.user.id,
          authentication_mode: 'claimed_agent',
          resource_type: 'scenario',
          resource_id: savedAsk.id,
        })
        .execute();
      f.events.length = 0;
      const params = { workspaceId: f.scope.workspaceId, workflowId: added.id };
      const moved = await f.service.changeSurface(f.context, params, {
        surface: 'cli',
      });
      // The person who moved it is now its person, so the mix attempts and
      // places it on the new surface; its API-worded ask is deleted so
      // generation writes it again for the CLI.
      expect(
        await runtime.db
          .selectFrom('workflows')
          .select('created_by')
          .where('id', '=', added.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ created_by: f.graph.user.id });
      expect(
        await runtime.db
          .selectFrom('scenarios')
          .select(['deleted_by'])
          .where('id', '=', ask.id)
          .where('deleted_at', 'is not', null)
          .executeTakeFirst(),
      ).toEqual({ deleted_by: f.graph.user.id });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('resource_id')
          .where('org_id', '=', f.scope.orgId)
          .where('action', '=', 'scenario.deleted')
          .execute(),
      ).toEqual([{ resource_id: ask.id }]);
      expect(
        await runtime.db
          .selectFrom('scenarios')
          .select('id')
          .where('id', 'in', [personAsk.id, savedAsk.id])
          .where('deleted_at', 'is', null)
          .orderBy('id')
          .execute(),
      ).toEqual(
        [{ id: personAsk.id }, { id: savedAsk.id }].sort((x, y) =>
          x.id.localeCompare(y.id),
        ),
      );
      expect(moved).toMatchObject({ surface: 'cli', lastAttempt: null });
      expect(
        moved.versions.map(({ version, inUse }) => [version, inUse]),
      ).toEqual([
        [2, true],
        [1, false],
      ]);
      expect(moved.versions[0]).toMatchObject({
        job: 'export the list of bounced emails',
        outcome: 'A list of the emails Mailer could not deliver was exported.',
      });
      expect(
        await runtime.db
          .selectFrom('workflow_versions')
          .select(['version', 'status', 'created_by'])
          .where('workflow_id', '=', added.id)
          .orderBy('version')
          .execute(),
      ).toEqual([
        { version: 1, status: 'superseded', created_by: null },
        { version: 2, status: 'not_gated', created_by: null },
      ]);
      expect(f.events).toMatchObject([
        {
          name: 'brand-vault/attempts.requested',
          data: { scope: { kind: 'job', surface: 'cli' } },
        },
        {
          name: 'workflows/generation.requested',
          data: { workflowId: added.id },
        },
        { name: 'workflows/version.ready' },
      ]);
      // Added on the API only, then moved: the API is now removed, the CLI not.
      expect(await removedSurfaces(runtime.db, f)).toEqual([
        'api',
        'mcp_server',
      ]);
      // Who removed the job from which surface, and the move, in the audit log.
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_ref', 'metadata'])
          .where('org_id', '=', f.scope.orgId)
          .where('action', 'in', [
            'workflow.surface_removed',
            'workflow.surface_changed',
          ])
          .orderBy('id')
          .execute(),
      ).toEqual([
        ...['mcp_server', 'cli'].map((surface) => ({
          action: 'workflow.surface_removed',
          resource_ref: 'mailer/export-the-list-of-bounced-emails',
          metadata: {
            workspaceId: f.scope.workspaceId,
            productKey: 'mailer',
            surface,
          },
        })),
        {
          action: 'workflow.surface_removed',
          resource_ref: 'mailer/export-the-list-of-bounced-emails',
          metadata: {
            workspaceId: f.scope.workspaceId,
            productKey: 'mailer',
            surface: 'api',
          },
        },
        {
          action: 'workflow.surface_changed',
          resource_ref: null,
          metadata: {
            workspaceId: f.scope.workspaceId,
            from: 'api',
            to: 'cli',
          },
        },
      ]);

      await f.service.addJob(f.context, f.scope.workspaceId, {
        job: 'export the list of bounced emails',
        productKey: 'mailer',
        surfaces: ['mcp_server'],
      });
      await expect(
        f.service.changeSurface(f.context, params, { surface: 'mcp_server' }),
      ).rejects.toThrow(
        'This job already has a workflow on mcp_server. Open that workflow instead of moving this one.',
      );
      await expect(
        f.service.changeSurface(f.context, params, { surface: 'web_app' }),
      ).rejects.toThrow(
        'This product has no web_app surface in its Brand Vault.',
      );

      // Getting started is the sign-up on its account's own surface: moving
      // it would leave the product without one.
      await runtime.db
        .updateTable('workflows')
        .set({ capability_key: 'mailer/getting-started' })
        .where('id', '=', added.id)
        .execute();
      await expect(
        f.service.changeSurface(f.context, params, { surface: 'api' }),
      ).rejects.toThrow(
        'Getting started is tried on the surface its account is made on, so it cannot be moved.',
      );
    });
  });

  // Fails if a person's job whose sentence starts "Getting started" gets a
  // key in Getting started's names (decided 2026-11-21): every reader of that
  // key (the move, Try the job again, the last attempt, and an ask turned on,
  // all through isGettingStartedKey) would take it for the sign-up job.
  it('keeps a person’s “getting started with webhooks” an ordinary job', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const { items } = await f.service.addJob(f.context, f.scope.workspaceId, {
        job: 'getting started with webhooks',
        productKey: 'mailer',
        surfaces: ['api'],
      });
      const workflow = items[0]!.workflow;
      expect(workflow.capabilityKey).toBe(
        'mailer/job-getting-started-with-webhooks',
      );
      expect(isGettingStartedKey(workflow.capabilityKey!)).toBe(false);
      const params = {
        workspaceId: f.scope.workspaceId,
        workflowId: workflow.id,
      };

      // Its last attempt is its job's attempt, not a sign-up's.
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          kind: 'job',
          model: 'claude-opus-5-5',
          product_key: 'mailer',
          capability_key: workflow.capabilityKey,
          surface: 'api',
          started_at: new Date('2026-11-21T06:00:00Z'),
          ended_at: new Date('2026-11-21T06:00:00Z'),
          result: 'stopped',
          stopped_by: 'Webhooks need a verified domain.',
        })
        .execute();
      expect(
        await f.service.readiness(f.context, {
          ...params,
          workflowVersionId: workflow.versions[0]!.id,
        }),
      ).toEqual({
        lastAttempt: {
          result: 'stopped',
          stoppedBy: 'Webhooks need a verified domain.',
        },
      });

      // Try the job again asks for this job, not everything due.
      f.events.length = 0;
      await f.service.regenerate(f.context, params);
      expect(f.events).toMatchObject([
        {
          name: 'brand-vault/attempts.requested',
          data: {
            scope: {
              kind: 'job',
              capabilityKey: 'mailer/job-getting-started-with-webhooks',
            },
          },
        },
      ]);

      // And it can be moved.
      expect(
        await f.service.changeSurface(f.context, params, { surface: 'cli' }),
      ).toMatchObject({ surface: 'cli' });
    });
  });

  // Fails if archiving leaves the job on its surface (decided 2026-11-21: an
  // archived workflow is never written again): the next settled attempt or
  // publish would write it again as a goal, and the mix would keep placing
  // and attempting it. Adding the job there by hand must clear it.
  it('archiving removes the job from its surface, with its audit fact, and adding it by hand clears it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const added = await addOnApi(f);
      expect(await removedSurfaces(runtime.db, f)).toEqual([
        'cli',
        'mcp_server',
      ]);
      await f.service.archive(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: added.id,
      });
      expect(await removedSurfaces(runtime.db, f)).toEqual([
        'api',
        'cli',
        'mcp_server',
      ]);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['resource_ref', 'metadata'])
          .where('org_id', '=', f.scope.orgId)
          .where('action', '=', 'workflow.surface_removed')
          .orderBy('id', 'desc')
          .limit(1)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        resource_ref: 'mailer/export-the-list-of-bounced-emails',
        metadata: {
          workspaceId: f.scope.workspaceId,
          productKey: 'mailer',
          surface: 'api',
        },
      });

      const again = await addOnApi(f);
      expect(again.id).not.toBe(added.id);
      expect(await removedSurfaces(runtime.db, f)).toEqual([
        'cli',
        'mcp_server',
      ]);
    });
  });

  // Fails if regenerate drafts from the Brand Vault again where the job can
  // be attempted, or the readiness read starts anything or shows a failure
  // of ours as the product's.
  it('asks for the job to be attempted again, and reads the last attempt without starting anything', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const added = await addOnApi(f);
      f.events.length = 0;
      await f.service.regenerate(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: added.id,
      });
      expect(f.events).toMatchObject([
        {
          name: 'brand-vault/attempts.requested',
          data: {
            reason: 'regenerate',
            scope: { kind: 'job', surface: 'api' },
          },
        },
      ]);

      const attempt = (
        result: 'stopped' | null,
        failure: string | null,
        at: string,
      ) =>
        runtime.db
          .insertInto('brand_attempts')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            kind: 'job',
            model: 'claude-opus-5-5',
            product_key: 'mailer',
            capability_key: 'mailer/export-the-list-of-bounced-emails',
            surface: 'api',
            started_at: new Date(at),
            ended_at: new Date(at),
            result,
            stopped_by: result === null ? null : 'Exports need the Pro plan.',
            failure_cause: failure,
          })
          .execute();
      await attempt('stopped', null, '2026-11-21T06:00:00Z');
      // Newer, but ours: never shown.
      await attempt(null, 'report_refused', '2026-11-21T07:00:00Z');
      f.events.length = 0;
      const read = await f.service.readiness(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: added.id,
        workflowVersionId: added.versions[0]!.id,
      });
      expect(read).toEqual({
        lastAttempt: {
          result: 'stopped',
          stoppedBy: 'Exports need the Pro plan.',
        },
      });
      expect(f.events).toEqual([]);
    });
  });

  // Fails if someone gives Ask Agentrail an attempt that failed on our side,
  // another workflow's attempt, or drops the agent's steps and the product's
  // words it needs to explain "Why?".
  it('reads the last attempt in the agent’s own words for Ask Agentrail', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const added = await addOnApi(f);
      const params = { workspaceId: f.scope.workspaceId, workflowId: added.id };
      expect(await f.service.lastAttemptDetail(f.context, params)).toEqual({
        attempt: null,
      });
      const agent = {
        result: 'stopped',
        steps: [
          {
            action: 'asked for the bounced emails export',
            where: 'POST api.mailer.test/exports',
            saw: '402 Exports need the Pro plan.',
            event: { file: 'network', seq: 4 },
            found: null,
          },
        ],
        outcome: null,
        stoppedReason: 'paid_plan',
        stoppedBy: 'Exports need the Pro plan.',
        notMadeReason: null,
        notMadeBecause: null,
        endedEvent: { file: 'network', seq: 4 },
        neededFirst: 'A Pro plan',
        leftBehind: [],
        waitUntil: null,
      };
      const insert = (at: string, failure: string | null) =>
        runtime.db
          .insertInto('brand_attempts')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            kind: 'job',
            model: 'claude-opus-5-5',
            product_key: 'mailer',
            capability_key: 'mailer/export-the-list-of-bounced-emails',
            surface: 'api',
            started_at: new Date(at),
            ended_at: new Date(at),
            result: failure === null ? 'stopped' : null,
            stopped_by: failure === null ? agent.stoppedBy : null,
            failure_cause: failure,
            report: JSON.stringify({ agent }),
          })
          .execute();
      await insert('2026-11-21T06:00:00Z', null);
      // Newer, but ours: never read.
      await insert('2026-11-21T07:00:00Z', 'report_refused');
      expect(await f.service.lastAttemptDetail(f.context, params)).toEqual({
        attempt: {
          result: 'stopped',
          surface: 'api',
          stoppedReason: 'paid_plan',
          stoppedBy: 'Exports need the Pro plan.',
          notMadeReason: null,
          notMadeBecause: null,
          neededFirst: 'A Pro plan',
          steps: [
            {
              action: 'asked for the bounced emails export',
              where: 'POST api.mailer.test/exports',
              saw: '402 Exports need the Pro plan.',
            },
          ],
        },
      });
    });
  });

  // Fails if the list stops naming a getting started's sign-up, reads only
  // the moves (ownedGettingStarted names none here), names the line instead
  // of the account, names one with no twin, or misses a twin that is a
  // person's workflow: JobBoard's two sign-up rows read alike without it.
  it('names the sign-up each getting started gets into', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const vault = mailerSnapshot();
      const twoSignUps = {
        ...vault,
        company: {
          ...vault.company,
          surfaces: [
            { kind: 'sign_up', key: 'mailer.test/signup', facts: {} },
            { kind: 'sign_up', key: 'mailer.test/docs/start', facts: {} },
            { kind: 'sign_up', key: 'mailer.test/join', facts: {} },
          ],
        },
      } as unknown as typeof vault;
      const service = createWorkflowManagementService({
        database: runtime.db,
        snapshots: {
          readVaultSnapshot: () => Promise.resolve(twoSignUps),
          currentVersionId: () => Promise.resolve(f.vault.id),
        },
        publisher: { publish: () => Promise.resolve() },
      });
      const rows = await runtime.db
        .insertInto('workflows')
        .values(
          [
            // Each at its own account's place: the first account by key
            // (mailer.test/docs/start) keeps the plain key.
            ['mailer/getting-started', 'Get Started with Mailer'],
            [
              'mailer/getting-started-mailer.test/signup',
              'Get started with Mailer',
            ],
            // A third account's, alone with its title.
            ['mailer/getting-started-mailer.test/join', 'Join Mailer'],
          ].map(([capabilityKey, title]) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            product_key: 'mailer',
            capability_key: capabilityKey!,
            surface: 'sign_up' as const,
            title: title!,
          })),
        )
        .returning(['id', 'capability_key'])
        .execute();
      // Listed once each has a version in use.
      await runtime.db
        .insertInto('workflow_versions')
        .values(
          rows.map((row) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            workflow_id: row.id,
            version: 1,
            content: JSON.stringify(f.input.content),
            brand_vault_version_id: f.vault.id,
            product_start: 'none' as const,
            status: 'ready' as const,
          })),
        )
        .execute();
      const listed = await service.list(f.context, f.scope.workspaceId, {
        limit: 50,
      });
      expect(
        Object.fromEntries(
          listed.items.map(({ capabilityKey, signUp }) => [
            capabilityKey,
            signUp,
          ]),
        ),
      ).toEqual({
        'mailer/getting-started': 'mailer.test/docs/start',
        'mailer/getting-started-mailer.test/signup': 'mailer.test/signup',
        'mailer/getting-started-mailer.test/join': null,
      });
      // A person's workflow of the same title makes it a twin, as the list
      // groups any two rows of one title: it is named then.
      const [mine] = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          product_key: 'mailer',
          surface: 'sign_up',
          title: 'join mailer',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .execute();
      await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: mine!.id,
          version: 1,
          content: JSON.stringify(f.input.content),
          brand_vault_version_id: f.vault.id,
          product_start: 'none',
          status: 'ready',
        })
        .execute();
      const again = await service.list(f.context, f.scope.workspaceId, {
        limit: 50,
      });
      expect(
        again.items.find(
          ({ capabilityKey }) =>
            capabilityKey === 'mailer/getting-started-mailer.test/join',
        )?.signUp,
      ).toBe('mailer.test/join');
    });
  });

  // Fails if someone reads the Brand Vault for a write's answer after the
  // write commits again: a read that fails there answers 500 for a saved
  // edit, and its retry is refused as an edit of a version no longer shown.
  it('reads the vault for an edited Get started twin before the edit commits', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      const vault = mailerSnapshot();
      const twoSignUps = {
        ...vault,
        company: {
          ...vault.company,
          surfaces: [
            { kind: 'sign_up', key: 'mailer.test/signup', facts: {} },
            { kind: 'sign_up', key: 'mailer.test/docs/start', facts: {} },
          ],
        },
      } as unknown as typeof vault;
      // The store answers the edit's first read, then fails every read.
      let reads = 0;
      const service = createWorkflowManagementService({
        database: runtime.db,
        snapshots: {
          readVaultSnapshot: () => {
            reads += 1;
            return reads === 1
              ? Promise.resolve(twoSignUps)
              : Promise.reject(new Error('the vault blob is unreadable'));
          },
          currentVersionId: () => Promise.resolve(f.vault.id),
        },
        publisher: { publish: () => Promise.resolve() },
      });
      const rows = await runtime.db
        .insertInto('workflows')
        .values(
          [
            ['mailer/getting-started', 'Get Started with Mailer'],
            [
              'mailer/getting-started-mailer.test/signup',
              'Get started with Mailer',
            ],
          ].map(([capabilityKey, title]) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            product_key: 'mailer',
            capability_key: capabilityKey!,
            surface: 'sign_up' as const,
            title: title!,
          })),
        )
        .returning(['id'])
        .execute();
      const versions = await runtime.db
        .insertInto('workflow_versions')
        .values(
          rows.map((row) => ({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            workflow_id: row.id,
            version: 1,
            content: JSON.stringify(f.input.content),
            brand_vault_version_id: f.vault.id,
            product_start: 'none' as const,
            status: 'ready' as const,
          })),
        )
        .returning(['id'])
        .execute();

      const edited = await service.update(
        f.context,
        { workspaceId: f.scope.workspaceId, workflowId: rows[1]!.id },
        {
          ...f.input,
          title: 'Get started with Mailer',
          baseVersionId: versions[1]!.id,
        },
      );

      expect(edited.signUp).toBe('mailer.test/signup');
      expect(reads).toBe(1);
    });
  });

  // Fails if the list reads the Brand Vault to name a sign-up no row shows:
  // a lone Get started has no twin to be told apart from, so the list must
  // not read the vault, and so cannot fail on it.
  it('reads no Brand Vault for a lone Get started', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await fixture(runtime);
      let reads = 0;
      const service = createWorkflowManagementService({
        database: runtime.db,
        snapshots: {
          readVaultSnapshot: () => {
            reads += 1;
            return Promise.reject(new Error('the vault blob is unreadable'));
          },
          currentVersionId: () => Promise.resolve(f.vault.id),
        },
        publisher: { publish: () => Promise.resolve() },
      });
      const [row] = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          product_key: 'mailer',
          capability_key: 'mailer/getting-started',
          surface: 'sign_up',
          title: 'Get started with Mailer',
        })
        .returning('id')
        .execute();
      await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          workflow_id: row!.id,
          version: 1,
          content: JSON.stringify(f.input.content),
          brand_vault_version_id: f.vault.id,
          product_start: 'none',
          status: 'ready',
        })
        .execute();
      const listed = await service.list(f.context, f.scope.workspaceId, {
        limit: 50,
      });
      expect(listed.items.map(({ signUp }) => signUp)).toEqual([null]);
      const detail = await service.get(f.context, {
        workspaceId: f.scope.workspaceId,
        workflowId: row!.id,
      });
      expect(detail.signUp).toBeNull();
      expect(reads).toBe(0);
    });
  });
});
