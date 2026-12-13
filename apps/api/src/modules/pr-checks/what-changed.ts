import type {
  PrCheckChanged,
  PrCheckChangedSurface,
  PrCheckSurface,
  PrCheckSurfaceBuilds,
  SimulationSurface,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';
import { PrCheckPageRefusedError } from '../../ports/pr-check-web.js';
import { RECOMMENDATION_WINDOW_DAYS } from '../recommendations/pass.js';
import {
  loadRecord,
  RecordNotStoredError,
} from '../simulation-judging/record-loading.js';
import type { JudgedRecord } from '../simulation-judging/workflow-evaluation.js';
import { diffApi, readApi, typesEntryOf } from './domain/api-diff.js';
import { diffTools, toolsChanged } from './domain/mcp-tools.js';
import {
  buildPackageJson,
  filesThatDiffer,
  packageFiles,
} from './domain/package-tarball.js';
import { visibleTextOf } from './domain/page-text.js';
import { docsPagesRead } from './domain/what-runs-used.js';
import {
  endEarly,
  mcpPathOf,
  previewAddress,
  stillFindingBuilds,
  type StepEnded,
} from './find-builds.js';
import {
  checkScopeOf,
  scopeOf,
  type PrCheckContext,
  type PrCheckTarget,
} from './job-context.js';
import { listRecentWorkflowRuns, setPrCheckChanged } from './repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Recent runs read per query; every page is read, so this sizes a query, not the selection. */
const RUNS_PAGE = 500;

export type ChangedOutcome =
  { readonly kind: 'changed'; readonly changed: PrCheckChanged } | StepEnded;

/**
 * What the PR changes, by comparing its build with the base build, with no
 * model call: a package's files byte for byte, the
 * docs pages recent runs read by their status and visible text, a hosted MCP
 * server's tools. Nothing differs on any surface: skipped
 * `nothing_changed`, no run.
 */
export async function compareBuilds(
  context: PrCheckContext,
  target: PrCheckTarget,
  surfaces: readonly PrCheckSurface[],
  builds: readonly PrCheckSurfaceBuilds[],
): Promise<ChangedOutcome> {
  if (!(await stillFindingBuilds(context, target))) return { kind: 'ended' };
  const changed: PrCheckChangedSurface[] = [];
  for (const [index, surface] of surfaces.entries()) {
    const build = builds[index];
    if (build === undefined)
      throw new InvariantViolationError(
        `PR check ${target.checkId} has a surface with no builds`,
      );
    // One surface at a time: each reads two builds.
    // eslint-disable-next-line no-await-in-loop
    const found = await compareSurface(context, target, surface, build);
    if (found === 'refused' || found === 'needs_sign_in') {
      // eslint-disable-next-line no-await-in-loop
      await endEarly(
        context,
        target,
        found === 'refused' ? 'no_pr_build' : 'preview_needs_sign_in',
      );
      return { kind: 'ended' };
    }
    if (found !== null) changed.push(found);
  }
  await setPrCheckChanged(context.database, {
    ...checkScopeOf(target),
    changed,
  });
  if (changed.length === 0) {
    await endEarly(context, target, 'nothing_changed');
    return { kind: 'ended' };
  }
  return { kind: 'changed', changed };
}

async function compareSurface(
  context: PrCheckContext,
  target: PrCheckTarget,
  surface: PrCheckSurface,
  build: PrCheckSurfaceBuilds,
): Promise<PrCheckChangedSurface | null | 'refused' | 'needs_sign_in'> {
  if (surface.package !== undefined && build.base.kind === 'package') {
    const [base, pr] = await Promise.all([
      context.web.downloadPackage(build.base.url).then(packageFiles),
      context.web.downloadPackage(build.pr.url).then(packageFiles),
    ]);
    const files = filesThatDiffer(base, pr);
    if (files.length === 0) return null;
    const baseEntry = typesEntryOf(buildPackageJson(base));
    const prEntry = typesEntryOf(buildPackageJson(pr));
    return {
      kind: 'package',
      package: surface.package,
      files,
      api:
        baseEntry === null || prEntry === null
          ? null
          : diffApi(readApi(base, baseEntry), readApi(pr, prEntry)),
    };
  }
  if (surface.host === undefined || build.pr.kind !== 'deployment') return null;
  try {
    if (surface.surfaceKind === 'mcp_server') {
      const [live, preview] = await Promise.all([
        context.web.readMcpTools(
          `https://${surface.host}${mcpPathOf(surface)}`,
        ),
        context.web.readMcpTools(previewAddress(build.pr.url, surface)),
      ]);
      // Readable when the builds were found; one that asks for a sign-in
      // since cannot be compared.
      if (live.kind !== 'tools' || preview.kind !== 'tools')
        return 'needs_sign_in';
      const tools = diffTools(live.tools, preview.tools);
      return toolsChanged(tools)
        ? {
            kind: 'mcp_server',
            entityKey: surface.entityKey,
            host: surface.host,
            tools,
          }
        : null;
    }
    const pages = await pagesRecentRunsRead(context, target, surface);
    const preview = new URL(build.pr.url).origin;
    const differing: string[] = [];
    for (const page of pages) {
      const live = new URL(page);
      // Pages are compared one by one, each pair of reads together.
      // eslint-disable-next-line no-await-in-loop
      const [a, b] = await Promise.all([
        context.web.readPage(page),
        context.web.readPage(`${preview}${live.pathname}${live.search}`),
      ]);
      if (
        a.status !== b.status ||
        visibleTextOf(a.body) !== visibleTextOf(b.body)
      )
        differing.push(page);
    }
    return differing.length === 0
      ? null
      : {
          kind: 'docs',
          entityKey: surface.entityKey,
          host: surface.host,
          pages: differing,
        };
  } catch (error: unknown) {
    // A page, a redirect or an endpoint that is not public https: the
    // preview is not one agents could be tested against.
    if (error instanceof PrCheckPageRefusedError) return 'refused';
    throw error;
  }
}

/** Every docs page of the surface the workspace's recent workflow runs read. */
async function pagesRecentRunsRead(
  context: PrCheckContext,
  target: PrCheckTarget,
  surface: PrCheckSurface,
): Promise<string[]> {
  const pages = new Set<string>();
  // The recommendations pass's window: the last seven days' runs.
  const since = new Date(
    context.now().getTime() - RECOMMENDATION_WINDOW_DAYS * DAY_MS,
  );
  await eachRecordSince(
    context,
    scopeOf(target),
    { since, surfaces: ['docs'], newestFirst: false, skip: () => false },
    (_run, record) => {
      if (surface.host === undefined) return;
      for (const page of docsPagesRead(record.steps, {
        host: surface.host,
        ...(surface.path === undefined ? {} : { path: surface.path }),
      }))
        pages.add(page);
    },
  );
  return [...pages];
}

/** A recent run, by its workflow. */
export interface RecentRun {
  readonly id: string;
  readonly workflowId: string;
}

/**
 * Every workflow run of the surface kinds, one record at a
 * time, narrowed by their `surface_used` data points: the
 * workspace's scheduled runs since `since` (null: any time). `skip` passes
 * a run over before its record is loaded. A run whose attempt stored no record is passed over.
 */
export async function eachRecordSince(
  context: Pick<PrCheckContext, 'database' | 'records'>,
  scope: { readonly orgId: string; readonly workspaceId: string },
  input: {
    readonly since: Date | null;
    readonly surfaces: readonly SimulationSurface[];
    /** The draft reads newest first; what changed, oldest first. */
    readonly newestFirst: boolean;
    readonly skip: (run: RecentRun) => boolean;
  },
  each: (run: RecentRun, record: JudgedRecord) => void,
): Promise<void> {
  const { since, surfaces } = input;
  for (let after: { createdAt: Date; id: string } | undefined; ;) {
    // eslint-disable-next-line no-await-in-loop -- the next page starts after this one's last run
    const runs = await listRecentWorkflowRuns(context.database, {
      ...scope,
      since,
      surfaces,
      limit: RUNS_PAGE,
      newestFirst: input.newestFirst,
      ...(after === undefined ? {} : { after }),
    });
    for (const run of runs) {
      const recent = { id: run.id, workflowId: run.workflow_id };
      if (input.skip(recent)) continue;
      let record: JudgedRecord;
      try {
        // One record at a time: a week of records does not fit in memory at once.
        // eslint-disable-next-line no-await-in-loop
        record = await loadRecord(context.records, scope, run.id);
      } catch (error: unknown) {
        if (error instanceof RecordNotStoredError) continue;
        throw error;
      }
      each(recent, record);
    }
    const last = runs.at(-1);
    if (runs.length < RUNS_PAGE || last === undefined) return;
    after = { createdAt: last.created_at, id: last.id };
  }
}
