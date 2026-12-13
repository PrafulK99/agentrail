import type { DatabaseExecutor } from '@agentrail/db';

import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import {
  MAILER,
  MAILER_FACT,
  mailerSnapshot,
} from './brand-vault-snapshots.js';
import {
  insertQueuedRun,
  insertWorkflowVersion,
} from './simulation-builders.js';

/**
 * Sign-up runs: readiness gate runs of a workflow that starts at sign-up,
 * on Mailer's vault version, so a claim builds their assignments and the
 * persona rebuilds their secrets as it would on prod.
 */

/** Every vault version these runs link to reads as Mailer's. */
export const signUpSnapshots: SnapshotReader = {
  readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
  currentVersionId: () => Promise.resolve(undefined),
};

/** A sign-up workflow's version, with or without a browser. */
export async function insertSignUpWorkflow(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly browserSetup?: 'playwright_mcp' | null;
  },
) {
  const { content } = buildWorkflowContent(mailerSnapshot(), {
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
    overlayFiles: [],
  });
  const links = await insertWorkflowVersion(executor, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    content,
  });
  await executor
    .updateTable('workflow_versions')
    .set({
      product_start: 'sign_up',
      browser_setup: input.browserSetup ?? null,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', links.workflowVersionId)
    .execute();
  return links;
}

/** A queued gate run of `links`' workflow version: a known-good one unless named. */
export async function insertSignUpRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly createdBy: string;
    readonly links: Awaited<ReturnType<typeof insertSignUpWorkflow>>;
    readonly gateRun?: 'known_good' | 'do_nothing';
    readonly createdAt?: Date;
  },
) {
  const { run } = await insertQueuedRun(executor, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    createdBy: input.createdBy,
    ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
  });
  await executor
    .updateTable('simulation_runs')
    .set({
      run_kind: 'gate',
      gate_run: input.gateRun ?? 'known_good',
      product_key: MAILER.product.key,
      workflow_version_id: input.links.workflowVersionId,
      brand_vault_version_id: input.links.brandVaultVersionId,
    })
    .where('id', '=', run.id)
    .execute();
  return run;
}
