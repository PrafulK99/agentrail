import { readWorkflowContent } from '@agentrail/contracts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createScenarioGenerationService } from '../../src/modules/scenarios/service.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import { createWorkflowGenerationService } from '../../src/modules/workflows/service.js';
import type { WorkflowDraft } from '../../src/prompts/setup-generation/workflows.js';
import { listMixWorkflows } from '../../src/modules/scenarios/repository.js';
import {
  PAGE_SIZE,
  readVersionContents,
} from '../../src/modules/workflows/repository.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

const sendAnEmail: WorkflowDraft = {
  title: 'Send an email',
  steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
  results: [
    {
      title: 'An email was accepted',
      confirmsStep: 1,
      confirmedBy: MAILER_FACT.sendApi,
      readBack: null,
      repoFile: null,
    },
  ],
  seeds: [],
  starter: 'nextjs',
  personFirst: [],
  overlayFiles: [{ path: 'lib/mailer.ts', content: 'export {};\n' }],
};
const built = buildWorkflowContent(mailerSnapshot(), sendAnEmail);
// What a reader gets back for the version 1 content stored.
const readBack = readWorkflowContent(built.content);

async function workspace(executor: DatabaseExecutor) {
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
  return { graph, scope, versionId: vault.id } as const;
}

async function withStore<T>(
  body: (store: Awaited<ReturnType<typeof createBlobStore>>) => Promise<T>,
) {
  const root = await mkdtemp(join(tmpdir(), 'workflow-overlays-'));
  try {
    return await body(
      await createBlobStore({
        backend: 'filesystem',
        profileId: storageProfileId('simulation-records'),
        rootDirectory: root,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('storing generated workflows', () => {
  // Fails if someone stores a regenerated version as anything but gating
  // (regenerated versions go live through their gates, the user,
  // 2026-11-07), or overwrites the earlier version instead of adding one.
  it("stores a new capability's version gating, and its regenerated version gating beside it", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const { scope, versionId } = await workspace(runtime.db);
        const service = createWorkflowGenerationService({
          database: runtime.db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
            currentVersionId: () => Promise.resolve(versionId),
          },
          overlays: store,
        });
        const accepted = (workflowId?: string) => ({
          target: {
            productKey: 'mailer',
            capabilityKey: 'send-email',
            changedFacts: [],
            ...(workflowId === undefined ? {} : { workflowId }),
          },
          draft: sendAnEmail,
          content: built.content,
          productStart: built.productStart,
          browserSetup: built.browserSetup,
        });

        const [first] = await service.store(scope, {
          versionId,
          model: 'claude-test',
          accepted: [accepted()],
        });
        // The regenerated version comes from a newer vault version.
        const newer = await runtime.db
          .insertInto('brand_vault_versions')
          .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
          .returning('id')
          .executeTakeFirstOrThrow();
        const [second] = await service.store(scope, {
          versionId: newer.id,
          model: 'claude-test',
          accepted: [accepted(first!.workflowId)],
        });

        const rows = await runtime.db
          .selectFrom('workflow_versions')
          .select([
            'id',
            'version',
            'status',
            'attention_reason',
            'overlay_files_key',
          ])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .orderBy('version')
          .execute();
        expect(
          rows.map(({ version, status, attention_reason }) => ({
            version,
            status,
            attention_reason,
          })),
        ).toEqual([
          { version: 1, status: 'gating', attention_reason: null },
          { version: 2, status: 'gating', attention_reason: null },
        ]);
        // Fails if someone asks gates for another vault version's versions:
        // only this vault version's gating ones await a gate.
        expect(await service.awaitingGates(scope, versionId)).toEqual([
          first?.workflowVersionId,
        ]);
        expect(await service.awaitingGates(scope, newer.id)).toEqual([
          second?.workflowVersionId,
        ]);
        expect(rows[0]?.overlay_files_key).toBe(
          `workflows/${scope.orgId}/${scope.workspaceId}/${rows[0]?.id}/overlay.tar`,
        );
      });
    });
  });
});

describe('storing generated workflows again', () => {
  // Fails if a manual request is deduplicated by vault version, or a replay reserves another immutable version.
  it('stores a forced same-vault regeneration once under its request-reserved version id', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const { scope, versionId } = await workspace(runtime.db);
        const service = createWorkflowGenerationService({
          database: runtime.db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
            currentVersionId: () => Promise.resolve(versionId),
          },
          overlays: store,
        });
        const accepted = {
          target: {
            productKey: 'mailer',
            capabilityKey: 'send-email',
            changedFacts: [],
          },
          draft: sendAnEmail,
          content: built.content,
          productStart: built.productStart,
          browserSetup: built.browserSetup,
        };
        const [first] = await service.store(scope, {
          versionId,
          model: 'test',
          accepted: [accepted],
        });
        const intendedVersionId = 'b21db627-fb45-40e5-8ff9-ab0ac7ef2384';
        const forced = {
          versionId,
          model: 'test',
          accepted: [
            {
              ...accepted,
              target: {
                ...accepted.target,
                workflowId: first!.workflowId,
                intendedVersionId,
              },
            },
          ],
        };
        const [created] = await service.store(scope, forced);
        const [replayed] = await service.store(scope, forced);
        expect(created).toEqual({
          workflowId: first!.workflowId,
          workflowVersionId: intendedVersionId,
        });
        expect(replayed).toEqual(created);
        expect(
          await runtime.db
            .selectFrom('workflow_versions')
            .select(['id', 'version', 'attention_reason'])
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .orderBy('version')
            .execute(),
        ).toEqual([
          { id: first!.workflowVersionId, version: 1, attention_reason: null },
          { id: intendedVersionId, version: 2, attention_reason: null },
        ]);
      });
    });
  });

  // Fails if someone drops the in-transaction checks: a store step replayed
  // after its commit, or a second run overlapping the first, would add a
  // second workflow for the capability.
  it('stores a capability once when the same store runs twice', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const { scope, versionId } = await workspace(runtime.db);
        const service = createWorkflowGenerationService({
          database: runtime.db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
            currentVersionId: () => Promise.resolve(versionId),
          },
          overlays: store,
        });
        const input = {
          versionId,
          model: 'claude-test',
          accepted: [
            {
              target: {
                productKey: 'mailer',
                capabilityKey: 'send-email',
                changedFacts: [],
              },
              draft: sendAnEmail,
              content: built.content,
              productStart: built.productStart,
              browserSetup: built.browserSetup,
            },
          ],
        };

        const [first] = await service.store(scope, input);
        const [second] = await service.store(scope, input);

        expect(second).toEqual(first);
        const counts = await runtime.db
          .selectFrom('workflow_versions')
          .select((eb) => eb.fn.countAll<string>().as('versions'))
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .executeTakeFirstOrThrow();
        expect(counts).toEqual({ versions: '1' });
      });
    });
  });
});

describe('a workspace deleted mid-run', () => {
  // Fails if someone lets a job queued before a workspace was deleted plan
  // model work or store rows for it.
  it('plans nothing and stores nothing for a deleted workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const { graph, scope, versionId } = await workspace(runtime.db);
        // A topic with no scenarios: a live workspace would write asks for its line.
        await runtime.db
          .insertInto('topics')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            name: 'Receipts',
            created_by: graph.user.id,
          })
          .execute();
        await runtime.db
          .updateTable('workspaces')
          .set({ deleted_at: new Date(), deleted_by: graph.user.id })
          .where('id', '=', scope.workspaceId)
          .execute();
        const service = createWorkflowGenerationService({
          database: runtime.db,
          snapshots: {
            readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
            currentVersionId: () => Promise.resolve(versionId),
          },
          overlays: store,
        });

        expect(await service.plan(scope, versionId)).toEqual({
          toDraft: [],
          undrafted: [],
        });
        expect(
          await createScenarioGenerationService({
            database: runtime.db,
            snapshots: {
              readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
              currentVersionId: () => Promise.resolve(versionId),
            },
          }).plan(scope, mailerSnapshot(), { workflowAsks: true }),
        ).toEqual({ rows: {}, topicNames: {}, lines: [] });
        expect(
          await service.store(scope, {
            versionId,
            model: 'claude-test',
            accepted: [
              {
                target: {
                  productKey: 'mailer',
                  capabilityKey: 'send-email',
                  changedFacts: [],
                },
                draft: { ...sendAnEmail, overlayFiles: [] },
                content: built.content,
                productStart: built.productStart,
                browserSetup: built.browserSetup,
              },
            ],
          }),
        ).toEqual([]);
        const rows = await runtime.db
          .selectFrom('workflows')
          .select('id')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect(rows).toEqual([]);
      });
    });
  });
});

describe('reading a whole workspace set', () => {
  // Fails if someone stops after the first page: a workspace with more
  // topics than one page holds would lose the rest from planning.
  it('reads every page of a set larger than one page', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope } = await workspace(runtime.db);
      await runtime.db
        .insertInto('workflows')
        .values(
          Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            product_key: 'mailer',
            capability_key: `job-${index}`,
            title: `Job ${index}`,
            created_by: graph.user.id,
          })),
        )
        .execute();

      expect(await listMixWorkflows(runtime.db, scope)).toHaveLength(
        PAGE_SIZE + 1,
      );
    });
  });
});

describe('reading version contents for analytics', () => {
  // Fails if someone drops a scope predicate: analytics and recommendations
  // pass version ids taken from runs, and another workspace's content must
  // never come back.
  it("returns this workspace's contents by version id, and none of another's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await withStore(async (store) => {
        const storeOne = async () => {
          const { scope, versionId } = await workspace(runtime.db);
          const service = createWorkflowGenerationService({
            database: runtime.db,
            snapshots: {
              readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
              currentVersionId: () => Promise.resolve(versionId),
            },
            overlays: store,
          });
          const [stored] = await service.store(scope, {
            versionId,
            model: 'claude-test',
            accepted: [
              {
                target: {
                  productKey: 'mailer',
                  capabilityKey: 'send-email',
                  changedFacts: [],
                },
                draft: sendAnEmail,
                content: built.content,
                productStart: built.productStart,
                browserSetup: built.browserSetup,
              },
            ],
          });
          return { scope, workflowVersionId: stored!.workflowVersionId };
        };
        const mailer = await storeOne();
        const other = await storeOne();

        const contents = await readVersionContents(runtime.db, mailer.scope, [
          mailer.workflowVersionId,
          other.workflowVersionId,
        ]);

        expect([...contents.keys()]).toEqual([mailer.workflowVersionId]);
        expect(contents.get(mailer.workflowVersionId)).toEqual(readBack);
      });
    });
  });
});
