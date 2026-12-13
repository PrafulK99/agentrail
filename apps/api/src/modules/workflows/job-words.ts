import {
  readBrandVaultSnapshot,
  readWorkflowContent,
  type SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { SnapshotReader } from '../brand-vaults/index.js';
import { findJobContentInUse, type Scope } from './repository.js';

/** A job's words, and its outcome when a workflow wrote them. */
export interface JobWords {
  readonly text: string;
  /** Absent when the words come from the Brand Vault: no workflow wrote them. */
  readonly outcome?: string;
}

/**
 * A job's words and outcome: from the version in
 * use of the job's workflow when it has a job, else the text of the job fact
 * in the workspace's current Brand Vault, with no outcome. Undefined when
 * neither has the job; the caller then has its own source (the lister's
 * pending candidate).
 */
export async function jobWordsOf(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly snapshots: SnapshotReader;
  },
  scope: Scope,
  productKey: string,
  capabilityKey: string,
  surface: SimulationSurface,
): Promise<JobWords | undefined> {
  const stored = await findJobContentInUse(deps.database, scope, {
    productKey,
    capabilityKey,
    surface,
  });
  if (stored !== undefined) {
    const { job } = readWorkflowContent(stored);
    if (job !== null) return { text: job.text, outcome: job.outcome };
  }

  const versionId = await deps.snapshots.currentVersionId(scope);
  if (versionId === undefined) return undefined;
  // Read as version 2 whichever version the file is.
  const snapshot = readBrandVaultSnapshot(
    await deps.snapshots.readVaultSnapshot(scope, versionId),
  );
  const [fact] =
    snapshot.products
      .find(({ key }) => key === productKey)
      ?.capabilities.find(({ key }) => key === capabilityKey)?.facts.job ?? [];
  return fact === undefined ? undefined : { text: fact.value.text };
}
