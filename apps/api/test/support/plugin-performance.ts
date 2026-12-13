import { createHash } from 'node:crypto';
import type { DatabaseExecutor } from '@agentrail/db';
import { accessContextService } from '../../src/access/access-context-service.js';
import { insertActiveOrganizationGraph } from './auth-tenancy-builders.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import { mailerSnapshot, MAILER_FACT } from './brand-vault-snapshots.js';
export async function trackingFixture(
  db: DatabaseExecutor,
  existingGraph?: Awaited<ReturnType<typeof insertActiveOrganizationGraph>>,
) {
  const graph = existingGraph ?? (await insertActiveOrganizationGraph(db));
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const context = accessContextService.requireAdmin(
    await accessContextService.requireOrganization(db, {
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
      authority: { externalAuthUserId: graph.user.external_auth_id },
      externalAuthOrgId: graph.organization.external_auth_id!,
      externalAuthSessionId: 'tracking-test',
      tokenId: 'tracking-test',
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    }),
  );
  const vault = await db
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'product',
      key: 'mail',
    })
    .execute();
  const workflow = await db
    .insertInto('workflows')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      product_key: 'mail',
      title: 'Send mail',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const version = await db
    .insertInto('workflow_versions')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      workflow_id: workflow.id,
      version: 1,
      brand_vault_version_id: vault.id,
      status: 'gating',
      product_start: 'none',
      content: buildWorkflowContent(mailerSnapshot(), {
        title: 'Send mail',
        steps: [{ title: 'Send mail', facts: [MAILER_FACT.sendApi] }],
        results: [
          {
            title: 'Accepted',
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
      }).content,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const source = await db
    .insertInto('journey_sources')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'node',
      label: 'Backend',
      created_by: graph.user.id,
      secret_sha256: createHash('sha256').update(workflow.id).digest('hex'),
      secret_hint: 'ure1',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return {
    graph,
    scope,
    context,
    workflowId: workflow.id,
    versionId: version.id,
    sourceId: source.id,
  };
}
