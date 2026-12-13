import type { DatabaseExecutor } from '@agentrail/db';

import { findRunForEnding, findServedModels } from './execution-repository.js';
import { agentFingerprint, setupFingerprint } from './fingerprints.js';

export interface FingerprintAttempt {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly executionId: string;
}

/**
 * Both fingerprints, from the run, its workflow version and this attempt,
 * computed in the transaction that ends the run.
 */
export async function fingerprintsOf(
  executor: DatabaseExecutor,
  attempt: FingerprintAttempt,
  reported: {
    readonly cpus: number | null;
    readonly memoryBytes: string | null;
    readonly harnessVersion: string | null;
  },
): Promise<{ setup: string; agent: string }> {
  const run = await findRunForEnding(executor, attempt);
  const served = await findServedModels(executor, attempt);
  return {
    setup: setupFingerprint({
      start: run.product_start,
      keyPlacement: run.key_placement,
      mcpSetting: run.mcp_setting,
      browserSetup: run.browser_setup,
      repository: run.repository_url,
      commit: run.repository_commit,
      agentImageDigest: run.agent_image_digest,
      cpus: reported.cpus,
      memoryBytes: reported.memoryBytes,
      environmentImageDigest: run.prepared_image_digest,
      startedSignedIn: run.started_signed_in,
    }),
    agent: agentFingerprint(
      {
        agent: run.agent_name,
        imageDigest: run.agent_image_digest,
        modelRequested: run.model,
        harnessVersion: reported.harnessVersion,
      },
      served.map((row) => ({
        model: row.model,
        outputTokens: BigInt(row.output_tokens),
      })),
    ),
  };
}
