import type { DatabaseRuntime } from '@agentrail/db';

import {
  findLiveWorkspaceConnection,
  type WorkspaceScope,
} from './repository.js';

/**
 * The installation id of the workspace's live GitHub connection, if it has
 * one: what a Brand Vault `connection` run opens with `GithubSourceReader`. A paused installation is still
 * returned; GitHub refuses its token, and that refusal is the run's to report.
 */
export async function findWorkspaceGithubInstallation(
  database: DatabaseRuntime['db'],
  scope: WorkspaceScope,
): Promise<string | undefined> {
  const row = await findLiveWorkspaceConnection(database, {
    ...scope,
    provider: 'github',
  });
  return row?.external_id;
}
