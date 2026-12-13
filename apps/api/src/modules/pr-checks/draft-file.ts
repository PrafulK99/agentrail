import type {
  PrCheckFileDraft,
  PrCheckSurface,
  SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { stringify } from 'yaml';

import { NotFoundError } from '../../errors/index.js';
import {
  IntegrationReadRejectedError,
  type GithubPullRequests,
} from '../../ports/integration-vendor.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { findLiveWorkspaceConnection } from '../integrations/repository.js';
import type { RecordStorage } from '../simulation-judging/record-loading.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';
import { workflowSlug } from './domain/check-file.js';
import {
  calledServer,
  docsPagesRead,
  installedPackage,
} from './domain/what-runs-used.js';
import { repositorySurfaces } from './find-builds.js';
import {
  listWorkflowsForCheckFile,
  type WorkspaceScope,
} from './repository.js';
import { eachRecordSince } from './what-changed.js';

/** The drafted entries' agent and runs. */
const DRAFT_AGENT = 'claude-code';
const DRAFT_RUNS = 2;

export interface DraftDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly github: GithubPullRequests;
  readonly snapshots: SnapshotReader;
  readonly records: RecordStorage;
}

/**
 * The drafted check file for a connected repository:
 * one entry per workflow whose runs used the repository's package, pages or
 * tools, `agent: claude-code`, `runs: 2`. Worked out on each request,
 * nothing stored, with no time window: the workspace's workflow runs
 * narrowed by their stored `surface_used` data points, each workflow
 * stopping at its first run that used the repository.
 */
export async function draftCheckFile(
  deps: DraftDependencies,
  scope: WorkspaceScope,
  repository: string,
): Promise<PrCheckFileDraft> {
  const [owner, repo, ...more] = repository.split('/');
  if (owner === undefined || repo === undefined || more.length > 0)
    throw new NotFoundError(
      'Name the repository as owner/name, for example mailer/mailer-node.',
    );
  const connection = await findLiveWorkspaceConnection(deps.database, {
    ...scope,
    provider: 'github',
  });
  if (connection === undefined)
    throw new NotFoundError('This workspace has not connected GitHub.');
  const github = await deps.github.openInstallation(connection.external_id);
  const ref = { owner, repo };
  let defaultBranch: string;
  try {
    defaultBranch = await github.defaultBranch(ref);
  } catch (error: unknown) {
    // GitHub refused the read (404, 403): the app cannot see the repository,
    // the caller named one it was not given.
    if (error instanceof IntegrationReadRejectedError)
      throw new NotFoundError(
        `The Agentrail GitHub app cannot read ${repository}. Choose one of the repositories you gave it.`,
      );
    throw error;
  }
  const surfaces = await repositorySurfaces({
    github,
    snapshots: deps.snapshots,
    scope,
    repository: ref,
    ref: defaultBranch,
  });
  const serverNames = await mcpServerNames(deps.snapshots, scope, surfaces);
  const used = new Set<string>();
  if (surfaces.length > 0)
    await eachRecordSince(
      deps,
      scope,
      {
        since: null,
        newestFirst: true,
        surfaces: [...new Set(surfaces.flatMap(runSurfacesOf))],
        skip: (run) => used.has(run.workflowId),
      },
      (run, record) => {
        const matched = surfaces.some((surface) => {
          if (surface.package !== undefined)
            return installedPackage(record.steps, surface.package);
          if (surface.host === undefined) return false;
          if (surface.surfaceKind === 'mcp_server')
            return calledServer(
              record.steps,
              serverNames.get(surface.entityKey) ?? [],
            );
          return (
            docsPagesRead(record.steps, {
              host: surface.host,
              ...(surface.path === undefined ? {} : { path: surface.path }),
            }).length > 0
          );
        });
        if (matched) used.add(run.workflowId);
      },
    );
  const workflows = (await listWorkflowsForCheckFile(deps.database, scope))
    .filter((workflow) => used.has(workflow.id))
    .sort((a, b) => a.title.localeCompare(b.title));
  if (workflows.length === 0)
    return {
      repository,
      text: [
        `# No workflow's runs used ${repository}'s package, pages or tools yet.`,
        '# List a workflow by its name to check it on every pull request.',
        'checks: []',
        '',
      ].join('\n'),
    };
  return {
    repository,
    text: stringify({
      checks: workflows.map((workflow) => ({
        workflow: workflowSlug(workflow.title),
        agent: DRAFT_AGENT,
        runs: DRAFT_RUNS,
      })),
    }),
  };
}

/** The `surface_used` kinds whose runs can use a surface. */
function runSurfacesOf(surface: PrCheckSurface): SimulationSurface[] {
  if (surface.package === undefined)
    return surface.surfaceKind === 'mcp_server' ? ['mcp_server'] : ['docs'];
  const kind = surface.surfaceKind;
  return kind === 'sdk' || kind === 'cli' || kind === 'mcp_server'
    ? ['sdk', 'cli', kind]
    : ['sdk', 'cli'];
}

/**
 * The name of each matched MCP server surface, by entity key: an
 * `mcp_call` names the server the way the agent's client was configured
 * (`mcpServerName`).
 */
async function mcpServerNames(
  snapshots: SnapshotReader,
  scope: WorkspaceScope,
  surfaces: readonly PrCheckSurface[],
): Promise<Map<string, string[]>> {
  if (!surfaces.some((surface) => surface.surfaceKind === 'mcp_server'))
    return new Map();
  const versionId = await snapshots.currentVersionId(scope);
  if (versionId === undefined) return new Map();
  const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
  return new Map(
    [
      ...snapshot.company.surfaces,
      ...snapshot.products.flatMap((product) => product.surfaces),
    ]
      .filter((surface) => surface.kind === 'mcp_server')
      .map((surface) => [surface.key, [mcpServerName(surface)]]),
  );
}
