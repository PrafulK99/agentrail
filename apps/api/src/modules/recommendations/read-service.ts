import {
  recommendationEditSchema,
  recommendationLastPassSchema,
  recommendationObservationsSchema,
  recommendationTruthSchema,
  simulationTestPlanSchema,
  simulationTestResultSchema,
  type SimulationTestResult,
  type RecommendationDetail,
  type RecommendationsBadgeResponse,
  type RecommendationListQuery,
  type RecommendationListResponse,
  type RecommendationMuteBody,
  type RecommendationSummary,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { ConflictError, NotFoundError } from '../../errors/index.js';
import { createSimulationAnalyticsService } from '../simulation-analytics/index.js';
import type { SimulationTestsService } from '../simulation-tests/index.js';
import { afterShipping } from './after-shipping.js';
import { mergeChoiceCounts } from './pass.js';
import {
  changeStatus,
  countOpenRecommendations,
  listVisibleRecommendations,
  lockLiveWorkspace,
  lockRecommendationStatus,
  readLatestAskVersions,
  readNewestTests,
  readPairNames,
  readRecommendation,
  readRunEvidenceVersions,
  readRunScenarioIds,
  readScenarioMeta,
  type NewestTestRow,
  type RecommendationRow,
  type Scope,
} from './repository.js';
import { refusalOf } from './test-service.js';
import { RECOMMENDATION_RESOURCE } from './service.js';
import {
  affects,
  evidencePrompt,
  headline,
  line,
  shownWhatHappened,
  testedFixPrompt,
  type WordingInput,
} from './wording.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Each window of measured after you ship: the pass's own seven days. */
const AFTER_SHIPPING_DAYS = 7;

/** The pair results the tested-fix prompt and the screen word. */
const RESULT_WORDS: Readonly<Record<string, string>> = {
  helped: 'helped',
  worse: 'worse',
  no_clear_change: 'no clear change',
  fix_not_seen: 'fix not seen',
  too_few_reached:
    'too few runs reached the page to tell; measured after you ship this change',
  not_tested: 'not tested: its runs ended on our side',
  pending: 'running',
  counted: 'rechecked',
};

/** A test row as the reads see it. */
function testOf(row: NewestTestRow | undefined) {
  if (row === undefined) return null;
  return {
    row,
    recheck: row.rules === null,
    running: row.ended_at === null,
    result: simulationTestResultSchema.nullable().parse(row.result),
  };
}

const RECOMMENDATION_MUTED = 'recommendation.muted';
const RECOMMENDATION_UNMUTED = 'recommendation.unmuted';
const NOT_FOUND = 'This recommendation does not exist in this workspace.';

export interface RecommendationReadService {
  badge(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<RecommendationsBadgeResponse>;
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: RecommendationListQuery,
  ): Promise<RecommendationListResponse>;
  get(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
  ): Promise<RecommendationDetail>;
  /** Open or Fixed → Muted, with an optional reason. */
  mute(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
    body?: RecommendationMuteBody,
  ): Promise<RecommendationDetail>;
  /** Muted → Open. */
  unmute(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
  ): Promise<RecommendationDetail>;
}

/** What the rows on a page need beside themselves: pair names, ask kinds. */
async function readContext<Row extends RecommendationRow>(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly Row[],
  extraPairs: readonly string[] = [],
) {
  const parsed = rows.map((row) => ({
    row,
    lastPass: recommendationLastPassSchema.parse(row.last_pass),
    observations: recommendationObservationsSchema.parse(row.observations),
  }));
  const pairIds = new Set<string>(extraPairs);
  for (const { lastPass, observations } of parsed) {
    for (const p of lastPass.pairs) pairIds.add(p.agentModelId);
    for (const o of observations) pairIds.add(o.agentModelId);
  }
  const scenarioIds = rows.flatMap((row) =>
    row.scenario_id === null ? [] : [row.scenario_id],
  );
  const legacyAskRunIds = parsed.flatMap(({ row, lastPass, observations }) =>
    row.scenario_id !== null && lastPass.askText === undefined
      ? observations.map((o) => o.runId)
      : [],
  );
  // One after the other: the executor may be a transaction (performance.md).
  const names = await readPairNames(executor, [...pairIds]);
  const scenarios = await readScenarioMeta(executor, scope, scenarioIds);
  const evidenceByRun = await readRunEvidenceVersions(
    executor,
    scope,
    legacyAskRunIds,
  );
  return { parsed, names, scenarios, evidenceByRun };
}

type Parsed = Awaited<ReturnType<typeof readContext>>['parsed'][number];
type ScenarioMeta = Awaited<ReturnType<typeof readScenarioMeta>>;
type EvidenceByRun = Awaited<ReturnType<typeof readRunEvidenceVersions>>;

function askTextOf(
  { row, lastPass, observations }: Parsed,
  evidenceByRun: EvidenceByRun,
): string | null {
  if (lastPass.askText !== undefined) return lastPass.askText;
  if (row.scenario_id === null) return null;
  const truth =
    row.truth === null ? null : recommendationTruthSchema.parse(row.truth);
  const pinnedVersionId =
    truth?.route === 'capability' ? truth.scenarioVersionId : null;
  let best:
    { readonly askText: string; readonly endedAt: Date | null } | undefined;
  let pinned:
    { readonly askText: string; readonly endedAt: Date | null } | undefined;
  for (const o of observations) {
    const candidate = evidenceByRun.get(o.runId);
    if (candidate === undefined) continue;
    if (
      pinnedVersionId !== null &&
      candidate.scenarioVersionId === pinnedVersionId &&
      (pinned === undefined ||
        (candidate.endedAt?.getTime() ?? -Infinity) >
          (pinned.endedAt?.getTime() ?? -Infinity))
    ) {
      pinned = candidate;
    }
    if (
      best === undefined ||
      (candidate.endedAt?.getTime() ?? -Infinity) >
        (best.endedAt?.getTime() ?? -Infinity)
    ) {
      best = candidate;
    }
  }
  return (pinned ?? best)?.askText ?? null;
}

function wordingOf(
  parsed: Parsed,
  names: ReadonlyMap<string, string>,
  scenarios: ScenarioMeta,
  evidenceByRun: EvidenceByRun,
): WordingInput {
  const { row, lastPass } = parsed;
  const normalizedPass: WordingInput['lastPass'] = {
    ...lastPass,
    choices: mergeChoiceCounts(lastPass.choices),
  };
  return {
    whatHappened: row.what_happened,
    // Worked out on read, never stored: a pick on a named ask. A
    // competitor pick at a failed product step (stage `use`, no ask) is
    // raised only from named asks (observe.ts), so it is always a switch.
    switched:
      row.what_happened === 'picked_a_competitor' &&
      (row.scenario_id === null
        ? row.stage === 'use' || row.stage === 'sign_up'
        : scenarios.get(row.scenario_id)?.kind === 'named'),
    stage: row.stage,
    status: row.status,
    askText: askTextOf(parsed, evidenceByRun),
    lastPass: normalizedPass,
    names,
  };
}

/** The runs that hit it, of the runs that reached its place, over every pair. */
function hitRunsOf({ lastPass }: Parsed) {
  return lastPass.pairs.reduce(
    (sum, pair) => ({
      hit: sum.hit + pair.hit,
      reached: sum.reached + pair.reached,
    }),
    { hit: 0, reached: 0 },
  );
}

function displayPlace({ row, lastPass }: Parsed): string {
  return lastPass.displayPlace ?? row.place;
}

function summaryOf(
  parsed: Parsed,
  wording: WordingInput,
  test: ReturnType<typeof testOf>,
  displayedHeadline = headline(wording),
): RecommendationSummary {
  const { row, lastPass } = parsed;
  const shown = shownWhatHappened(row.what_happened, lastPass);
  return {
    id: row.id,
    status: row.status,
    cameBack: row.came_back,
    whatHappened: shown,
    failedAs: shown === 'works_only_on_some_pairs' ? row.what_happened : null,
    switched: wording.switched,
    cause: row.cause,
    stage: row.stage,
    surface: row.surface,
    headline: displayedHeadline,
    line: line(wording),
    affects: affects(wording),
    mutedReason: row.muted_reason,
    lastSeenAt: row.last_seen_at.toISOString(),
    test:
      test === null
        ? null
        : {
            recheck: test.recheck,
            running: test.running,
            overall: test.result?.overall ?? null,
          },
  };
}

/** What the detail adds beside the row: the newest test and what can start. */
interface DetailExtras {
  readonly test: ReturnType<typeof testOf>;
  /** The newest test of the edit: a later Recheck never hides its result. */
  readonly editTest: ReturnType<typeof testOf>;
  readonly afterShipping: RecommendationDetail['afterShipping'];
  readonly actions: RecommendationDetail['actions'];
}

function detailOf(
  parsed: Parsed,
  names: ReadonlyMap<string, string>,
  scenarios: ScenarioMeta,
  evidenceByRun: EvidenceByRun,
  extras: DetailExtras,
): RecommendationDetail {
  const { row, lastPass, observations } = parsed;
  const wording = wordingOf(parsed, names, scenarios, evidenceByRun);
  const truth =
    row.truth === null ? null : recommendationTruthSchema.parse(row.truth);
  const edit =
    row.edit === null ? null : recommendationEditSchema.parse(row.edit);
  const nameOf = (id: string) => names.get(id) ?? 'An agent';
  const { test, editTest } = extras;
  const named = (result: SimulationTestResult) => ({
    ...result,
    pairs: result.pairs.map((pair) => ({
      ...pair,
      name: nameOf(pair.agentModelId),
    })),
  });
  const tested =
    edit?.kind === 'content' &&
    editTest !== null &&
    !editTest.running &&
    editTest.result?.overall === 'helped'
      ? testedFixPrompt(
          wording,
          edit,
          editTest.result.pairs.map((pair) => ({
            name: nameOf(pair.agentModelId),
            result: RESULT_WORDS[pair.result] ?? pair.result,
            finish: pair.finish,
          })),
        )
      : null;
  return {
    ...summaryOf(parsed, wording, test),
    place: displayPlace(parsed),
    daysSeen: lastPass.daysSeen,
    pairs: lastPass.pairs.map((p) => ({ ...p, name: nameOf(p.agentModelId) })),
    choices: mergeChoiceCounts(lastPass.choices),
    choseProduct: lastPass.choseProduct.map((p) => ({
      ...p,
      name: nameOf(p.agentModelId),
    })),
    proof:
      truth?.route === 'capability' && truth.verdict === 'proven'
        ? { capabilityKey: truth.capabilityKey, factIds: truth.factIds }
        : null,
    runs: observations.map((o) => ({
      runId: o.runId,
      seq: o.seq,
      name: nameOf(o.agentModelId),
    })),
    prompt: tested ?? evidencePrompt(wording),
    edit,
    newestTest:
      test === null
        ? null
        : {
            id: test.row.id,
            recheck: test.recheck,
            running: test.running,
            runsPerSide: simulationTestPlanSchema.parse(test.row.plan)
              .runsPerSide,
            result: test.result === null ? null : named(test.result),
          },
    afterShipping: extras.afterShipping,
    actions: extras.actions,
  };
}

export function createRecommendationReadService({
  database,
  tests,
  audits = auditWriter,
  now = () => new Date(),
}: {
  database: DatabaseRuntime['db'];
  /**
   * The test engine, for the runs each button spends; absent where
   * simulations or the Brand Vault are not configured, and then nothing can
   * be started.
   */
  tests?: SimulationTestsService | undefined;
  audits?: AuditWriter;
  now?: () => Date;
}): RecommendationReadService {
  const analytics = createSimulationAnalyticsService();

  /** The before and after windows' scheduled runs, for the measured pairs. */
  async function afterShippingOf(
    scope: Scope,
    row: RecommendationRow,
    test: ReturnType<typeof testOf>,
  ): Promise<RecommendationDetail['afterShipping']> {
    if (row.place_changed_at === null) return null;
    const lastPass = recommendationLastPassSchema.parse(row.last_pass);
    const pairs =
      row.cause === 'couldnt_find_it'
        ? lastPass.pairs.filter((p) => p.hit > 0).map((p) => p.agentModelId)
        : (test?.result?.pairs ?? [])
            .filter((pair) => pair.result === 'too_few_reached')
            .map((pair) => pair.agentModelId);
    const scenarioIds =
      row.scenario_id === null
        ? await readRunScenarioIds(
            database,
            scope,
            recommendationObservationsSchema
              .parse(row.observations)
              .map((o) => o.runId),
          )
        : [row.scenario_id];
    const changed = row.place_changed_at;
    const window = (from: number, to: number) =>
      analytics
        .readPassRuns(database, scope, {
          since: new Date(changed.getTime() + from * DAY_MS),
          until: new Date(changed.getTime() + to * DAY_MS),
          allSeries: true,
        })
        .then((runs) =>
          runs.filter((run) => scenarioIds.includes(run.scenarioId)),
        );
    const [before, after] = await Promise.all([
      window(-AFTER_SHIPPING_DAYS, 0),
      window(0, AFTER_SHIPPING_DAYS),
    ]);
    const names = await readPairNames(database, pairs);
    return {
      placeChangedAt: changed.toISOString(),
      pairs: afterShipping({ pairs, before, after }).map((pair) => ({
        ...pair,
        name: names.get(pair.agentModelId) ?? 'An agent',
        changes: pair.changes.map((change) => ({
          ...change,
          on: change.on.toISOString(),
        })),
      })),
    };
  }

  /** The runs each button spends, or null when it is not offered. */
  async function actionsOf(
    scope: Scope,
    row: RecommendationRow,
    test: ReturnType<typeof testOf>,
  ): Promise<RecommendationDetail['actions']> {
    if (tests === undefined)
      return { runTest: null, addRuns: null, recheck: null };
    if (refusalOf(row, test?.running ?? false) !== null)
      return { runTest: null, addRuns: null, recheck: null };
    const evidenceRuns = recommendationObservationsSchema
      .parse(row.observations)
      .map((one) => one.runId);
    const asks = await readLatestAskVersions(database, scope, evidenceRuns);
    const recheckRuns = await tests.plannedRuns(scope, asks, false);
    return {
      runTest: null,
      addRuns: null,
      recheck: recheckRuns > 0 ? recheckRuns : null,
    };
  }

  async function detail(scope: Scope, id: string, executor: DatabaseExecutor) {
    const row = await readRecommendation(executor, scope, id);
    if (row === undefined) throw new NotFoundError(NOT_FOUND);
    const test = testOf((await readNewestTests(executor, scope, [id]))[0]);
    const editTest =
      test === null || !test.recheck
        ? test
        : testOf((await readNewestTests(executor, scope, [id], true))[0]);
    const { parsed, names, scenarios, evidenceByRun } = await readContext(
      executor,
      scope,
      [row],
      test?.result?.pairs.map((pair) => pair.agentModelId) ?? [],
    );
    const [one] = parsed;
    if (one === undefined) throw new NotFoundError(NOT_FOUND);
    return detailOf(one, names, scenarios, evidenceByRun, {
      test,
      editTest,
      // The edit's test decides which pairs are measured after shipping: a
      // later Recheck has no too-few-reached pair.
      afterShipping: await afterShippingOf(scope, row, editTest),
      actions: await actionsOf(scope, row, test),
    });
  }

  /** A person's status change, from the statuses that allow it. */
  async function personChange(
    context: OrganizationAccessContext,
    workspaceId: string,
    id: string,
    change: {
      readonly from: readonly ('open' | 'fixed' | 'muted')[];
      readonly to: 'open' | 'muted';
      readonly reason: string | null;
      readonly action: string;
      readonly refused: string;
    },
  ): Promise<RecommendationDetail> {
    const scope = await accessContextService.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    return database.transaction().execute(async (tx) => {
      // A workspace deleted after the access check accepts no change.
      if (!(await lockLiveWorkspace(tx, scope)))
        throw new NotFoundError(NOT_FOUND);
      const current = await lockRecommendationStatus(tx, scope, id);
      if (current === undefined) throw new NotFoundError(NOT_FOUND);
      if (!change.from.includes(current.status))
        throw new ConflictError(change.refused);
      await changeStatus(tx, scope, {
        id,
        expected: [current.status],
        fields: buildStatusChange({
          status: change.to,
          changedBy: context.userId,
          now: now(),
        }),
        setBy: { by: 'person' },
        cameBack: false,
        mutedReason: change.reason,
      });
      await audits.append(tx, {
        orgId: scope.orgId,
        attribution: context.attribution,
        action: change.action,
        resourceType: RECOMMENDATION_RESOURCE,
        resourceId: id,
        metadata: {
          from: current.status,
          workspaceId: scope.workspaceId,
          ...(change.reason === null ? {} : { reason: change.reason }),
        },
        correlationId: null,
      });
      return detail(scope, id, tx);
    });
  }

  return {
    async badge(context, workspaceId) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      return { open: await countOpenRecommendations(database, scope) };
    },
    async list(context, workspaceId, query) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor('recommendations', query.cursor);
      const rows = await listVisibleRecommendations(database, scope, cursor);
      const { parsed, names, scenarios, evidenceByRun } = await readContext(
        database,
        scope,
        rows,
      );
      const search = query.q?.toLowerCase();
      const counts: RecommendationListResponse['counts'] = {
        status: { open: 0, fixed: 0, muted: 0 },
        stage: { find: 0, choose: 0, use: 0 },
      };
      const matching = parsed.flatMap((one) => {
        const wording = wordingOf(one, names, scenarios, evidenceByRun);
        const displayedHeadline = headline(wording);
        if (
          search !== undefined &&
          ![displayedHeadline, displayPlace(one), wording.askText].some(
            (value) => value?.toLowerCase().includes(search),
          )
        )
          return [];

        const { status, stage } = one.row;
        const stageFacet = stage === 'sign_up' ? 'use' : stage;
        const matchesStatus =
          query.status === undefined || status === query.status;
        const matchesStage =
          query.stage === undefined || stageFacet === query.stage;
        if (matchesStage) counts.status[status] += 1;
        if (matchesStatus) counts.stage[stageFacet] += 1;
        return matchesStage && matchesStatus && one.row.after_cursor
          ? [{ one, wording, displayedHeadline }]
          : [];
      });
      const page = matching.slice(0, query.limit);
      const last = page.at(-1)?.one.row;
      const newest = new Map(
        (
          await readNewestTests(
            database,
            scope,
            page.map(({ one }) => one.row.id),
          )
        ).map((test) => [test.recommendation_id, testOf(test)]),
      );
      return {
        items: page.map(({ one, wording, displayedHeadline }) => {
          const summary = summaryOf(
            one,
            wording,
            newest.get(one.row.id) ?? null,
            displayedHeadline,
          );
          return query.includeHitRuns
            ? { ...summary, hitRuns: hitRunsOf(one) }
            : summary;
        }),
        counts,
        nextCursor:
          matching.length > query.limit && last
            ? encodeTimestampIdCursor('recommendations', {
                createdAt: last.first_seen_at,
                id: last.id,
              })
            : null,
      };
    },
    async get(context, workspaceId, id) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      return detail(scope, id, database);
    },
    mute: (context, workspaceId, id, body) =>
      personChange(context, workspaceId, id, {
        from: ['open', 'fixed'],
        to: 'muted',
        reason: body?.reason ?? null,
        action: RECOMMENDATION_MUTED,
        refused: 'Only an open or fixed recommendation can be muted.',
      }),
    unmute: (context, workspaceId, id) =>
      personChange(context, workspaceId, id, {
        from: ['muted'],
        to: 'open',
        reason: null,
        action: RECOMMENDATION_UNMUTED,
        refused: 'Only a muted recommendation can be set back to open.',
      }),
  };
}
