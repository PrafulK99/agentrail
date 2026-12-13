import {
  simulationTestPlanSchema,
  simulationTestResultSchema,
  type PrCheckChanged,
  type PrCheckEntries,
  type PrCheckSurface,
  type PrCheckSurfaceBuilds,
  type SimulationProxyRule,
} from '@agentrail/contracts';

import type { AuditAttribution } from '../../audit/audit-writer.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  buildTarballRule,
  npmMetadataRules,
  npmPackumentSchema,
  withBuildAsLatest,
  type NpmPackument,
} from './domain/npm-metadata.js';
import {
  buildPackageJson,
  integrityOf,
  packageFiles,
} from './domain/package-tarball.js';
import {
  checkScopeOf,
  scopeOf,
  type PrCheckContext,
  type PrCheckTarget,
} from './job-context.js';
import { listTestsOfPrCheck } from '../simulation-tests/repository.js';
import { needsBaseRuns } from './domain/conclusion.js';
import {
  endPrCheck,
  findWorkspaceLive,
  lockPrCheck,
  setPrCheckEntries,
  startPrCheckTesting,
} from './repository.js';

/**
 * An entry's base runs cannot start: its agent model left its scenario. No
 * retry helps; the check ends could not finish and its queued runs are
 * cancelled.
 */
export class PrCheckBaseUnrunnableError extends Error {
  override readonly name = 'PrCheckBaseUnrunnableError';
}

/** PR checks start tests with no person behind them. */
const PR_CHECK_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'pr-checks' },
  authorityUserId: null,
  authenticationMode: 'system',
};

/** Each side's rules for the changed surfaces. */
export interface SideRules {
  readonly sideA: SimulationProxyRule[];
  readonly sideB: SimulationProxyRule[];
}

/**
 * The rules that make side A reach the base build and side B the PR build,
 * for the changed surfaces only:
 *
 * - npm package: on each side, npm's metadata answered with that side's
 *   build as latest (not a reach rule), and an identity route on the
 *   build's own tarball (the reach rule).
 * - docs: B routes the docs host (under its path scope) to the preview,
 *   reach on the changed pages' paths only; A marks the same route, since
 *   live is the base build.
 * - hosted MCP: B routes the host to the preview; A marks it.
 */
export async function buildRules(
  context: PrCheckContext,
  surfaces: readonly PrCheckSurface[],
  builds: readonly PrCheckSurfaceBuilds[],
  changed: PrCheckChanged,
): Promise<SideRules> {
  const sideA: SimulationProxyRule[] = [];
  const sideB: SimulationProxyRule[] = [];
  for (const [index, one] of changed.entries()) {
    const at = surfaces.findIndex((surface) =>
      one.kind === 'package'
        ? surface.package === one.package
        : // A docs surface can have several hosts the repository deploys:
          // the changed one is the one whose build is routed to.
          surface.entityKey === one.entityKey &&
          surface.host === one.host &&
          surface.package === undefined,
    );
    const surface = surfaces[at];
    const build = builds[at];
    if (surface === undefined || build === undefined)
      throw new InvariantViolationError(
        'Building the PR check rules failed: a changed surface has no builds',
      );
    const id = (name: string) => `${name}-${String(index + 1)}`;
    if (one.kind === 'package') {
      if (build.base.kind !== 'package')
        throw new InvariantViolationError(
          'Building the PR check rules failed: a package with no package base build',
        );
      // Both builds' metadata documents take npm's live metadata once.
      // eslint-disable-next-line no-await-in-loop
      const live: NpmPackument = npmPackumentSchema.parse(
        // eslint-disable-next-line no-await-in-loop
        await context.web.readNpmPackument(one.package),
      );
      // eslint-disable-next-line no-await-in-loop
      const [a, b] = await Promise.all([
        packageRules(context, live, build.base.url, id('a')),
        packageRules(context, live, build.pr.url, id('b')),
      ]);
      sideA.push(...a);
      sideB.push(...b);
      continue;
    }
    if (build.pr.kind !== 'deployment' || surface.host === undefined)
      throw new InvariantViolationError(
        'Building the PR check rules failed: a hosted surface with no preview deployment',
      );
    const route: Extract<SimulationProxyRule, { kind: 'route' }> = {
      id: id('route'),
      kind: 'route',
      mode: 'apply',
      reach: true,
      host: surface.host,
      ...(one.kind === 'docs' && surface.path !== undefined
        ? { pathPrefix: surface.path }
        : {}),
      to: new URL(build.pr.url).origin,
      ...(one.kind === 'docs'
        ? { reachPaths: one.pages.flatMap((page) => addressVariants(page)) }
        : {}),
    };
    sideB.push(route);
    sideA.push({ ...route, mode: 'mark' });
  }
  return { sideA, sideB };
}

/** One side's metadata `replace` and tarball route for a package build. */
async function packageRules(
  context: PrCheckContext,
  live: NpmPackument,
  tarball: string,
  suffix: string,
): Promise<SimulationProxyRule[]> {
  const bytes = await context.web.downloadPackage(tarball);
  const build = buildPackageJson(await packageFiles(bytes));
  return [
    ...npmMetadataRules({
      id: `pkg-${suffix}`,
      metadata: withBuildAsLatest({
        live,
        build,
        integrity: integrityOf(bytes),
        tarball,
      }),
    }),
    buildTarballRule({ id: `tar-${suffix}`, tarball }),
  ];
}

/**
 * Every address a changed page is served under:
 * with and without a trailing slash, and its `.md`.
 */
export function addressVariants(page: string): string[] {
  const path = new URL(page).pathname;
  const bare = path.length > 1 ? path.replace(/\/$/u, '') : path;
  return [...new Set([bare, `${bare}/`, `${bare}.md`])];
}

/** The entries whose workflow, scenario and agent resolved, with their index. */
function resolvedOf(entries: PrCheckEntries) {
  return entries.flatMap((entry, index) =>
    entry.scenarioVersionId !== null && entry.agentModelId !== null
      ? [
          {
            index,
            entry,
            scenarioVersionId: entry.scenarioVersionId,
            agentModelId: entry.agentModelId,
          },
        ]
      : [],
  );
}

export type StartOutcome =
  | { readonly kind: 'started'; readonly testIds: readonly string[] }
  /** No entry resolved: nothing runs, the check ends neutral. */
  | { readonly kind: 'nothing_to_run' }
  /** The check moved on or ended while the step waited. */
  | { readonly kind: 'ended' }
  /** The workspace was deleted, or its organisation is not active. */
  | { readonly kind: 'workspace_gone' };

/**
 * Starts every resolved entry's test, owned by the check: side B
 * only, on the entry's one pair, `runs` per side. All in one transaction
 * that also moves the check to `testing` and writes each test's id into its
 * entry, so "the check has a test" means it has all of them and a retry
 * after a lost answer starts none twice. The workspace is checked live on
 * every try.
 */
export async function startEntryTests(
  context: PrCheckContext,
  target: PrCheckTarget,
  input: { readonly entries: PrCheckEntries; readonly rules: SideRules },
): Promise<StartOutcome> {
  const scope = scopeOf(target);
  const existing = await listTestsOfPrCheck(context.database, {
    ...scope,
    prCheckId: target.checkId,
  });
  if (existing.length > 0)
    return { kind: 'started', testIds: existing.map((one) => one.id) };
  const resolved = resolvedOf(input.entries);
  if (resolved.length === 0) return { kind: 'nothing_to_run' };
  if (!(await findWorkspaceLive(context.database, scope))) {
    await endPrCheck(context.database, {
      ...checkScopeOf(target),
      expectedState: 'finding_builds',
      conclusion: 'neutral',
      reason: 'could_not_finish',
      now: context.now(),
    });
    return { kind: 'workspace_gone' };
  }
  const prepared = await context.tests.prepare(scope, [
    ...new Set(resolved.map((one) => one.scenarioVersionId)),
  ]);
  const outcome = await context.database.transaction().execute(async (tx) => {
    const moved = await startPrCheckTesting(tx, checkScopeOf(target));
    if (moved === undefined) return { kind: 'ended' } as const;
    const entries = [...input.entries];
    for (const one of resolved) {
      const ask = prepared.asks.get(one.scenarioVersionId);
      if (ask === undefined)
        throw new InvariantViolationError(
          `Starting PR check ${target.checkId} failed: entry ${String(one.index + 1)}'s scenario was not prepared`,
        );
      // One entry's test at a time, each its own rows, in this transaction.
      // eslint-disable-next-line no-await-in-loop
      const started = await context.tests.startTest(
        tx,
        { ...prepared, asks: new Map([[one.scenarioVersionId, ask]]) },
        {
          owner: { kind: 'pr_check', id: target.checkId },
          problemPairs: [],
          rules: input.rules.sideB,
          sideARules: input.rules.sideA,
          runsPerSide: one.entry.runs,
          pairs: [one.agentModelId],
          sides: ['b'],
          attribution: PR_CHECK_ATTRIBUTION,
          now: context.now(),
        },
      );
      entries[one.index] = { ...one.entry, testId: started.testId };
    }
    await setPrCheckEntries(tx, { ...checkScopeOf(target), entries });
    return {
      kind: 'started',
      testIds: entries.flatMap((entry) =>
        entry.testId === null ? [] : [entry.testId],
      ),
    } as const;
  });
  if (outcome.kind === 'started') await context.wakeRunner?.();
  return outcome;
}

/**
 * The base runs of an entry whose PR-build run did not do the job: the same runs on side A of the entry's test. Added
 * only under the check row's lock and while the check is `testing`, in the
 * same transaction, so a cancel or a second test end never meets a half
 * decision. Inngest's concurrency key limits executing steps, not runs, so
 * the lock is what keeps this to once.
 */
export async function addBaseRuns(
  context: PrCheckContext,
  target: PrCheckTarget,
  input: { readonly testId: string; readonly scenarioVersionId: string },
): Promise<{ readonly kind: 'added' | 'not_needed' | 'ended' }> {
  const scope = scopeOf(target);
  const prepared = await context.tests.prepare(scope, [
    input.scenarioVersionId,
  ]);
  const outcome = await context.database.transaction().execute(async (tx) => {
    const check = await lockPrCheck(tx, checkScopeOf(target));
    if (check?.state !== 'testing') return { kind: 'ended' } as const;
    const [test] = (
      await listTestsOfPrCheck(tx, { ...scope, prCheckId: target.checkId })
    ).filter((one) => one.id === input.testId);
    if (
      test === undefined ||
      !needsBaseRuns({
        ended: test.ended_at !== null,
        result:
          test.result === null
            ? null
            : simulationTestResultSchema.parse(test.result),
      })
    )
      return { kind: 'not_needed' } as const;
    // The entry's model left its scenario since the PR-build runs started:
    // add runs would queue none and leave the test reopened for good.
    const { pairs } = simulationTestPlanSchema.parse(test.plan);
    const ask = prepared.asks.get(input.scenarioVersionId);
    if (ask === undefined || !pairs.every((pair) => ask.pairs.includes(pair)))
      throw new PrCheckBaseUnrunnableError(
        `Adding base runs to PR check ${target.checkId} failed: the entry's agent model no longer runs its scenario`,
      );
    await context.tests.addRuns(tx, prepared, {
      testId: input.testId,
      sides: ['a'],
      attribution: PR_CHECK_ATTRIBUTION,
      now: context.now(),
    });
    return { kind: 'added' } as const;
  });
  if (outcome.kind === 'added') await context.wakeRunner?.();
  return outcome;
}
