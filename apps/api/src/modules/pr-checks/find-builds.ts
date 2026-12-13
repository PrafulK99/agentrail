import {
  PR_CHECK_SKIPPED_REASONS,
  prCheckSurfacesSchema,
  type PrCheckSurfaceBuilds,
  type PrCheckReason,
  type PrCheckSurface,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';

import { mapInBatches } from '../../domain/in-batches.js';
import type { GithubPullRequestInstallation } from '../../ports/integration-vendor.js';
import { PrCheckPageRefusedError } from '../../ports/pr-check-web.js';
import {
  isProductionEnvironment,
  previewEnvironmentOf,
} from './domain/deployment-environments.js';
import { matchSurfaces } from './domain/surface-matching.js';
import {
  checkScopeOf,
  openGithub,
  readCheck,
  repositoryRefOf,
  scopeOf,
  type PrCheckContext,
  type PrCheckTarget,
} from './job-context.js';
import {
  endPrCheck,
  setPrCheckBuilds,
  setPrCheckSurfaces,
} from './repository.js';

/** The check moved on, or ended (superseded, or early), while the step waited: it stops. */
export interface StepEnded {
  readonly kind: 'ended';
}

export type MatchOutcome =
  { readonly kind: 'matched'; readonly surfaces: PrCheckSurface[] } | StepEnded;

/** Files or deployment reads in flight at once while matching. */
const READS_AT_ONCE = 8;

/**
 * Matches the repository to the workspace's current Brand Vault:
 * every `package.json` at the head commit and the host of every production
 * environment's live deployment. Nothing matched ends the check neutral,
 * `unmatched`.
 */
export async function matchRepository(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<MatchOutcome> {
  const row = await readCheck(context, target, target.checkId);
  if (row.state !== 'finding_builds') return { kind: 'ended' };
  // Matched by an earlier look: the stored surfaces stand.
  if (row.surfaces !== null)
    return {
      kind: 'matched',
      surfaces: prCheckSurfacesSchema.parse(row.surfaces),
    };
  const surfaces = await repositorySurfaces({
    github: await openGithub(context, target),
    snapshots: context.snapshots,
    scope: scopeOf(target),
    repository: repositoryRefOf(target),
    ref: target.headSha,
  });
  if (surfaces.length === 0) {
    await endEarly(context, target, 'unmatched');
    return { kind: 'ended' };
  }
  await setPrCheckSurfaces(context.database, {
    ...checkScopeOf(target),
    surfaces,
  });
  return { kind: 'matched', surfaces };
}

/**
 * The workspace's current Brand Vault surfaces a repository matches at
 * `ref`: every `package.json` there and the host of every
 * production environment's live deployment. The drafted check file reads
 * them at the default branch.
 */
export async function repositorySurfaces(input: {
  readonly github: GithubPullRequestInstallation;
  readonly snapshots: PrCheckContext['snapshots'];
  readonly scope: { readonly orgId: string; readonly workspaceId: string };
  readonly repository: { readonly owner: string; readonly repo: string };
  readonly ref: string;
}): Promise<PrCheckSurface[]> {
  const { github, repository, ref } = input;
  const [paths, productions, versionId] = await Promise.all([
    github.packageJsonPathsAt({ ...repository, sha: ref }),
    productionDeployments(github, repository),
    input.snapshots.currentVersionId(input.scope),
  ]);
  const files = await mapInBatches(paths, READS_AT_ONCE, (path) =>
    github.readFileAt({ ...repository, path, ref }),
  );
  // No vault published yet: there is nothing in it to match.
  if (versionId === undefined) return [];
  return matchSurfaces(
    {
      packageJsons: files.flatMap((file) =>
        file.kind === 'read' ? [file.text] : [],
      ),
      productionHosts: productions.map((production) => production.host),
    },
    await input.snapshots.readVaultSnapshot(input.scope, versionId),
  ).map((surface) => ({ ...surface }));
}

/** A production environment, the host of its live deployment, and its commit. */
interface ProductionHost {
  readonly environment: string;
  readonly host: string;
  readonly sha: string;
}

/** Every production environment with a live deployment, and its host. */
async function productionDeployments(
  github: GithubPullRequestInstallation,
  repository: { owner: string; repo: string },
): Promise<ProductionHost[]> {
  const environments = (await github.listEnvironments(repository)).filter(
    isProductionEnvironment,
  );
  const live = await mapInBatches(environments, READS_AT_ONCE, (environment) =>
    github.newestLiveDeployment({ ...repository, environment }),
  );
  return live.flatMap((deployment) => {
    const host =
      deployment?.environmentUrl == null
        ? null
        : hostOf(deployment.environmentUrl);
    return deployment == null || host === null
      ? []
      : [{ environment: deployment.environment, host, sha: deployment.sha }];
  });
}

export type FindBuildsOutcome =
  /** Every surface's two builds, in the surfaces' order. */
  | { readonly kind: 'found'; readonly builds: PrCheckSurfaceBuilds[] }
  /** A build is missing and CI on `sha` still runs: wait for a build signal of that commit. */
  | { readonly kind: 'waiting' }
  | StepEnded;

/**
 * pkg.pr.new's address of a package's build of one commit:
 * the commit address, which never moves, not the PR address.
 */
export function packageBuildUrl(packageName: string, sha: string): string {
  return `https://pkg.pr.new/${packageName}@${sha}`;
}

/**
 * Looks for each surface's base build and PR build once. A
 * preview still deploying waits for it; a missing build waits while GitHub
 * says CI on its commit still runs, and otherwise ends the check neutral,
 * `no_pr_build` or `no_base_build`. A preview answering
 * 401 or 403 ends it `preview_needs_sign_in`. A preview whose
 * address is not public https, or a host no one production environment
 * serves (so no preview can be tied to it), ends it `no_pr_build`.
 */
export async function findBuilds(
  context: PrCheckContext,
  target: PrCheckTarget,
  surfaces: readonly PrCheckSurface[],
): Promise<FindBuildsOutcome> {
  if (!(await stillFindingBuilds(context, target))) return { kind: 'ended' };
  const github = await openGithub(context, target);
  const repository = repositoryRefOf(target);
  const builds: PrCheckSurfaceBuilds[] = [];
  for (const surface of surfaces) {
    // Each surface's builds are looked for in turn: the first missing one decides.
    // eslint-disable-next-line no-await-in-loop
    const found = await surfaceBuilds(context, target, surface);
    if (found.kind === 'found') {
      builds.push(found.builds);
      continue;
    }
    if (found.kind === 'needs_sign_in') {
      // eslint-disable-next-line no-await-in-loop
      await endEarly(context, target, 'preview_needs_sign_in');
      return { kind: 'ended' };
    }
    if (found.kind === 'deploying') return { kind: 'waiting' };
    if (found.kind === 'refused' || found.kind === 'untied') {
      // eslint-disable-next-line no-await-in-loop
      await endEarly(context, target, 'no_pr_build');
      return { kind: 'ended' };
    }
    const sha = found.side === 'pr' ? target.headSha : target.baseSha;
    // eslint-disable-next-line no-await-in-loop
    if (await github.ciRunning({ ...repository, sha })) {
      return { kind: 'waiting' };
    }
    // eslint-disable-next-line no-await-in-loop
    await endEarly(
      context,
      target,
      found.side === 'pr' ? 'no_pr_build' : 'no_base_build',
    );
    return { kind: 'ended' };
  }
  await setPrCheckBuilds(context.database, {
    ...checkScopeOf(target),
    builds,
  });
  return { kind: 'found', builds };
}

type SurfaceBuilds =
  | { readonly kind: 'found'; readonly builds: PrCheckSurfaceBuilds }
  | { readonly kind: 'missing'; readonly side: 'pr' | 'base' }
  | { readonly kind: 'needs_sign_in' }
  /** The preview's address is not public https: it is not a preview agents can reach. */
  | { readonly kind: 'refused' }
  /** A deployment of the head commit to the surface's preview environment is still going. */
  | { readonly kind: 'deploying' }
  /** No one production environment serves the surface's host, so no preview is its. */
  | { readonly kind: 'untied' };

/** GitHub's deployment states of a deployment not yet finished. */
const DEPLOYING = new Set(['pending', 'queued', 'in_progress']);

async function surfaceBuilds(
  context: PrCheckContext,
  target: PrCheckTarget,
  surface: PrCheckSurface,
): Promise<SurfaceBuilds> {
  if (surface.package !== undefined) {
    const pr = packageBuildUrl(surface.package, target.headSha);
    const base = packageBuildUrl(surface.package, target.baseSha);
    const [prFound, baseFound] = await Promise.all([
      context.web.packageBuildExists(pr),
      context.web.packageBuildExists(base),
    ]);
    if (!prFound) return { kind: 'missing', side: 'pr' };
    if (!baseFound) return { kind: 'missing', side: 'base' };
    return {
      kind: 'found',
      builds: {
        base: { kind: 'package', url: base },
        pr: { kind: 'package', url: pr },
      },
    };
  }
  if (surface.host === undefined) {
    throw new SurfaceUnaddressedError(
      'Finding the PR check builds failed: a matched surface has neither a package nor a host',
    );
  }
  // Docs and hosted MCP: the head commit's deployment of the preview
  // environment that belongs to the production environment serving the
  // surface's host; the live host is the base build, as the base branch
  // deploys it on merge.
  const github = await openGithub(context, target);
  const repository = repositoryRefOf(target);
  const serving = (await productionDeployments(github, repository)).filter(
    (production) => production.host === surface.host,
  );
  // No production environment, or more than one, serves the host: no
  // preview can be tied to the surface.
  const [production] = serving;
  if (production === undefined || serving.length > 1) return { kind: 'untied' };
  const base = {
    kind: 'live' as const,
    host: surface.host,
    sha: production.sha,
  };
  const deployments = await github.latestDeployments({
    ...repository,
    sha: target.headSha,
    environment: previewEnvironmentOf(production.environment),
  });
  const preview = deployments.find(
    (deployment) =>
      deployment.state === 'success' && deployment.environmentUrl !== null,
  );
  if (preview?.environmentUrl == null) {
    // A deployment of the head still going: wait for it, whether
    // or not its publisher runs a check suite.
    return deployments.some(
      (deployment) =>
        deployment.state !== null && DEPLOYING.has(deployment.state),
    )
      ? { kind: 'deploying' }
      : { kind: 'missing', side: 'pr' };
  }
  // A preview behind a sign-in cannot be read: a docs page that
  // answers 401 or 403, an MCP server that does.
  let needsSignIn: boolean;
  try {
    if (surface.surfaceKind === 'mcp_server') {
      const live = await context.web.readMcpTools(
        `https://${surface.host}${mcpPathOf(surface)}`,
      );
      const pr = await context.web.readMcpTools(
        previewAddress(preview.environmentUrl, surface),
      );
      needsSignIn =
        live.kind === 'needs_sign_in' || pr.kind === 'needs_sign_in';
    } else {
      const answer = await context.web.readPage(preview.environmentUrl);
      needsSignIn = answer.status === 401 || answer.status === 403;
    }
  } catch (error: unknown) {
    if (error instanceof PrCheckPageRefusedError) return { kind: 'refused' };
    throw error;
  }
  if (needsSignIn) return { kind: 'needs_sign_in' };
  return {
    kind: 'found',
    builds: { base, pr: { kind: 'deployment', url: preview.environmentUrl } },
  };
}

/** The MCP endpoint's path on its host, which matching stores with the host. */
export function mcpPathOf(surface: PrCheckSurface): string {
  if (surface.path === undefined)
    throw new SurfaceUnaddressedError(
      'Reading an MCP server failed: its matched surface has no endpoint path',
    );
  return surface.path;
}

/** The surface's address on the preview: the preview's origin, the same path. */
export function previewAddress(
  previewUrl: string,
  surface: PrCheckSurface,
): string {
  return `${new URL(previewUrl).origin}${mcpPathOf(surface)}`;
}

/** A stored surface with no package and no host: `matchSurfaces` gives every match one. */
export class SurfaceUnaddressedError extends Error {
  override readonly name = 'SurfaceUnaddressedError';
}

/** Whether the check is still finding builds; a superseded check is not. */
export async function stillFindingBuilds(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<boolean> {
  const row = await readCheck(context, target, target.checkId);
  return row.state === 'finding_builds';
}

/** Ends a check that is finding builds, neutral or skipped, with its reason; a push check always skipped. */
export async function endEarly(
  context: PrCheckContext,
  target: PrCheckTarget,
  reason: Exclude<
    PrCheckReason,
    'superseded' | 'pr_closed' | 'could_not_finish'
  >,
): Promise<void> {
  // A push check always ends skipped: it has no entries.
  const row = await readCheck(context, target, target.checkId);
  await endPrCheck(context.database, {
    ...checkScopeOf(target),
    expectedState: 'finding_builds',
    conclusion:
      row.entries === null || PR_CHECK_SKIPPED_REASONS.includes(reason)
        ? 'skipped'
        : 'neutral',
    reason,
    now: context.now(),
  });
}
