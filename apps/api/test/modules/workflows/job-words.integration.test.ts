import { readFileSync } from 'node:fs';

import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import type { SnapshotReader } from '../../../src/modules/brand-vaults/index.js';
import { jobWordsOf } from '../../../src/modules/workflows/job-words.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { mailerSnapshot } from '../../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

// Captured version 1 content (C0's prod fixtures): it has no job.
const versionOne = readFileSync(
  new URL(
    '../../../../../packages/contracts/test/fixtures/stored-workflow-content/agentrail-mcp-repo.json',
    import.meta.url,
  ),
  'utf8',
);

// Synthetic: no version 2 document is stored anywhere before its first
// writer. Mailer's "send an email" written from the job alone (workflows LLD
// D9): no steps, and the job_done judge on the outcome.
const versionTwo = JSON.stringify({
  schemaVersion: 2,
  job: {
    text: 'Send a transactional email from an app',
    outcome: 'Mailer accepted the email for delivery',
  },
  writtenFrom: { kind: 'job' },
  steps: [],
  results: [
    {
      key: 'r1',
      title: 'The email was accepted',
      confirms: null,
      signals: [
        { kind: 'judge', key: 'r1a', templateId: 'job_done', slot: 'outcome' },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
});

/** Mailer's current Brand Vault: its send-email job is "Send transactional email". */
const snapshots: SnapshotReader = {
  currentVersionId: () => Promise.resolve(mailerSnapshot().versionId),
  readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
};

/** A Mailer workspace whose send-email workflow on the API holds these versions. */
async function sendEmailWorkflow(
  executor: DatabaseExecutor,
  versions: readonly {
    readonly status: 'ready' | 'gating';
    readonly content: string;
  }[],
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
  const workflow = await executor
    .insertInto('workflows')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      product_key: 'mailer',
      capability_key: 'send-email',
      surface: 'api',
      title: 'Send an email',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('workflow_versions')
    .values(
      versions.map(({ status, content }, position) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        workflow_id: workflow.id,
        version: position + 1,
        content,
        brand_vault_version_id: vault.id,
        product_start: 'none' as const,
        status,
      })),
    )
    .execute();
  return scope;
}

describe('jobWordsOf', () => {
  // Fails if someone drops the version in use's job for the vault's words:
  // an attempt would be asked the vault's wording, not the workflow's.
  it("gives the job and outcome of the workflow's version in use", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const scope = await sendEmailWorkflow(runtime.db, [
        { status: 'ready', content: versionTwo },
      ]);
      expect(
        await jobWordsOf(
          { database: runtime.db, snapshots },
          scope,
          'mailer',
          'send-email',
          'api',
        ),
      ).toEqual({
        text: 'Send a transactional email from an app',
        outcome: 'Mailer accepted the email for delivery',
      });
    });
  });

  // Fails if someone drops the Brand Vault fallback: every workflow stored
  // today is version 1, with no job, so the job would have no words.
  it('gives the Brand Vault job fact, with no outcome, for a version 1 workflow', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const scope = await sendEmailWorkflow(runtime.db, [
        { status: 'ready', content: versionOne },
      ]);
      expect(
        await jobWordsOf(
          { database: runtime.db, snapshots },
          scope,
          'mailer',
          'send-email',
          'api',
        ),
      ).toEqual({ text: 'Send transactional email' });
    });
  });

  // Fails if someone reads the newest version instead of the version in use:
  // a version still being gated would word the job.
  it('reads the ready version, not a newer one being gated', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const scope = await sendEmailWorkflow(runtime.db, [
        { status: 'ready', content: versionOne },
        { status: 'gating', content: versionTwo },
      ]);
      expect(
        await jobWordsOf(
          { database: runtime.db, snapshots },
          scope,
          'mailer',
          'send-email',
          'api',
        ),
      ).toEqual({ text: 'Send transactional email' });
    });
  });
});
