import type { PrCheckEntries } from '@agentrail/contracts';

import { parseCheckFile, resolveEntries } from './domain/check-file.js';
import type { PrCheckContext } from './job-context.js';
import {
  listNamedScenarios,
  listScenarioPairs,
  listWorkflowsForCheckFile,
  type WorkspaceScope,
} from './repository.js';

/** The check file's path at the repository's root. */
export const CHECK_FILE_PATH = 'agentrail.yml';

export type CheckFileRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly message: string }
  | { readonly kind: 'present' }
  | { readonly kind: 'resolved'; readonly entries: PrCheckEntries };

/**
 * Reads the check file at the head commit, before the check's row
 * is inserted and outside any transaction. A push check needs to know only
 * that the file is there (`resolve` false); a check that tests parses it
 * and resolves its entries against the workspace.
 */
export async function readCheckFile(
  context: PrCheckContext,
  input: WorkspaceScope & {
    installationId: string;
    owner: string;
    repo: string;
    headSha: string;
    resolve: boolean;
  },
): Promise<CheckFileRead> {
  const github = await context.github.openInstallation(input.installationId);
  const read = await github.readFileAt({
    owner: input.owner,
    repo: input.repo,
    path: CHECK_FILE_PATH,
    ref: input.headSha,
  });
  if (read.kind === 'not_found') return { kind: 'missing' };
  if (!input.resolve) return { kind: 'present' };
  const parsed = parseCheckFile(read.text);
  if (parsed.kind === 'invalid')
    return { kind: 'invalid', message: parsed.message };
  const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
  const workflows = await listWorkflowsForCheckFile(context.database, scope);
  const namedScenarios = await listNamedScenarios(context.database, {
    ...scope,
    workflowIds: workflows.map((one) => one.id),
  });
  const pairs = await listScenarioPairs(context.database, {
    ...scope,
    scenarioIds: namedScenarios.map((one) => one.scenario_id),
  });
  return {
    kind: 'resolved',
    entries: resolveEntries(parsed.file, { workflows, namedScenarios, pairs }),
  };
}
