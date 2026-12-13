/**
 * computePass: observations
 * grouped by key (what happened, place, ask), raised at two runs, counted per
 * pair, proven true for find and choose, given a cause once, and moved
 * between Open and Fixed by runs. Pure: every read comes in.
 */
import type {
  BrandVaultSnapshot,
  RecommendationCause,
  RecommendationLastPass,
  RecommendationObservations,
  RecommendationStage,
  RecommendationStatus,
  RecommendationTruth,
  RecommendationWhatHappened,
  SimulationSurface,
} from '@agentrail/contracts';

import type { PassRun } from '../simulation-analytics/index.js';
import { decideCause, type CompanyFetches } from './cause.js';
import {
  eligibleFailure,
  type FactIndex,
  type Observation,
  type WorkflowFacts,
} from './observe.js';
import {
  choicePlace,
  hostlessRequest,
  isTargetProductChoice,
  maskedPlace,
  productName,
  productPlace,
  requestWithoutHost,
} from './places.js';
import { decideStatus, RUNS_TO_RAISE, type StatusChange } from './status.js';

export const RECOMMENDATION_WINDOW_DAYS = 7;

export interface RecommendationKey {
  readonly whatHappened: RecommendationWhatHappened;
  readonly place: string;
  /** The ask, for a find or choose problem. */
  readonly scenarioId: string | null;
}

export function keyText(key: RecommendationKey): string {
  return `${key.whatHappened}\n${key.place}\n${key.scenarioId ?? ''}`;
}

interface SupersededRecommendation {
  readonly id: string;
  readonly previousStatus: RecommendationStatus;
}

/** A stored row, as the pass needs it. */
export interface StoredRecommendation {
  readonly id: string;
  readonly key: RecommendationKey;
  readonly legacyPlace?: string;
  readonly superseded?: readonly SupersededRecommendation[];
  readonly stage: RecommendationStage;
  readonly surface: SimulationSurface;
  readonly cause: RecommendationCause | null;
  readonly truth: RecommendationTruth | null;
  readonly status: RecommendationStatus;
  readonly statusChangedAt: Date;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly lastPass: RecommendationLastPass;
  readonly observations: RecommendationObservations;
}

export interface RecommendationUpsert {
  readonly key: RecommendationKey;
  readonly legacyId?: string;
  readonly superseded?: readonly (SupersededRecommendation & {
    kept: string;
  })[];
  readonly stage: RecommendationStage;
  readonly surface: SimulationSurface;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly lastPass: RecommendationLastPass;
  readonly observations: RecommendationObservations;
  /** Written only while the row has none (the upsert keeps a stored cause). */
  readonly cause: RecommendationCause | null;
  readonly truth: RecommendationTruth | null;
  /** The runs that raised it, for a new row's `status_set_by`. */
  readonly hitRunIds: readonly string[];
  readonly reachedRunIds: readonly string[];
}

const STATUS_PRIORITY: Record<RecommendationStatus, number> = {
  muted: 0,
  open: 1,
  fixed: 2,
};

/** Keep the most protective status, then the canonical key, earliest sighting and lowest ID. */
export function collapseRows(
  rows: readonly StoredRecommendation[],
): StoredRecommendation[] {
  const representatives = new Map<string, StoredRecommendation>();
  for (const row of [...rows].sort(
    (a, b) =>
      STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] ||
      Number(a.legacyPlace !== undefined) -
        Number(b.legacyPlace !== undefined) ||
      a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
      a.id.localeCompare(b.id),
  )) {
    const key = keyText(row.key);
    const kept = representatives.get(key);
    representatives.set(
      key,
      kept === undefined
        ? row
        : {
            ...kept,
            firstSeenAt:
              row.firstSeenAt < kept.firstSeenAt
                ? row.firstSeenAt
                : kept.firstSeenAt,
            lastSeenAt:
              row.lastSeenAt > kept.lastSeenAt
                ? row.lastSeenAt
                : kept.lastSeenAt,
            observations: [
              ...new Map(
                [...row.observations, ...kept.observations].map((one) => [
                  one.runId,
                  one,
                ]),
              ).values(),
            ],
            lastPass: {
              ...kept.lastPass,
              reachedBy: [
                ...kept.lastPass.reachedBy,
                ...row.lastPass.reachedBy,
              ],
              ...(kept.key.scenarioId === null
                ? {}
                : {
                    displayPlace:
                      kept.lastPass.displayPlace ??
                      kept.legacyPlace ??
                      row.lastPass.displayPlace ??
                      row.legacyPlace,
                  }),
            },
            superseded: [
              ...(kept.superseded ?? []),
              { id: row.id, previousStatus: row.status },
              ...(row.superseded ?? []),
            ],
          },
    );
  }
  return [...representatives.values()];
}

function isLegacyRequest(row: StoredRecommendation): boolean {
  return row.key.scenarioId === null && hostlessRequest(row.key.place);
}

function reachedEntries(row: StoredRecommendation, run: PassRun) {
  return row.lastPass.reachedBy.filter(
    (entry) => entry.workflowId === run.workflowId,
  );
}

/** Record reads for the rows that current failures could not qualify. */
export function legacyRequestRecordIds(
  rows: readonly StoredRecommendation[],
  runs: readonly PassRun[],
): string[] {
  return rows
    .filter(isLegacyRequest)
    .flatMap((row) => [
      ...row.observations.map((one) => one.runId),
      ...runs
        .filter((run) => reachedEntries(row, run).length > 0)
        .map((run) => run.runId),
    ]);
}

function quietRequestPlace(
  row: StoredRecommendation,
  runs: readonly PassRun[],
  workflows: WorkflowFacts,
  touched: ReadonlyMap<string, ReadonlySet<string>>,
): string | undefined {
  const places = new Set<string>();
  const ownRuns = new Set(row.observations.map((one) => one.runId));
  const add = (place: string) => {
    if (isHttpPlace(place) && requestWithoutHost(place) === row.key.place)
      places.add(place);
  };
  for (const run of runs) {
    const entries = reachedEntries(row, run);
    const observed = ownRuns.has(run.runId);
    if (entries.length === 0 && !observed) continue;
    ownRuns.add(run.runId);
    for (const reached of run.stepsReached) {
      if (
        !observed &&
        !entries.some(
          (entry) =>
            entry.workflowVersionId === run.workflowVersionId &&
            entry.stepKey === reached.stepKey,
        )
      )
        continue;
      const place = reachedRequestPlace(run, reached, workflows);
      if (place !== undefined) add(place);
    }
  }
  for (const runId of ownRuns) {
    const recordPlaces = touched.get(runId);
    // A record may be missing, or a Recheck may add evidence after the reads.
    if (recordPlaces === undefined) return undefined;
    for (const place of recordPlaces) add(place);
  }
  return places.size === 1 ? places.values().next().value : undefined;
}

/** Qualify legacy requests only when the evidence names a single host. */
export function matchLegacyRequests(
  rows: readonly StoredRecommendation[],
  runs: readonly PassRun[],
  history?: {
    readonly workflows: WorkflowFacts;
    readonly touched: ReadonlyMap<string, ReadonlySet<string>>;
  },
): readonly StoredRecommendation[] {
  if (!rows.some(isLegacyRequest)) return rows;
  const byRequest = new Map<string, string | null>();
  for (const run of runs) {
    for (const failure of run.failures) {
      if (failure.subjectPlace === null || !eligibleFailure(failure)) continue;
      const place = maskedPlace(failure.subjectPlace);
      const request = requestWithoutHost(place);
      if (request === place) continue;
      const previous = byRequest.get(request);
      byRequest.set(
        request,
        previous === undefined || previous === place ? place : null,
      );
    }
  }
  return collapseRows(
    rows.map((row) => {
      if (!isLegacyRequest(row)) return row;
      const current = byRequest.get(row.key.place);
      const place =
        current === undefined && history !== undefined
          ? quietRequestPlace(row, runs, history.workflows, history.touched)
          : current;
      return place == null
        ? row
        : {
            ...row,
            key: { ...row.key, place },
            legacyPlace: row.key.place,
          };
    }),
  );
}

export interface PassPlan {
  readonly upserts: RecommendationUpsert[];
  readonly statusChanges: {
    readonly id: string;
    readonly change: StatusChange;
  }[];
}

export function computePass(input: {
  readonly workflows: WorkflowFacts;
  readonly activePairIds: ReadonlySet<string>;
  readonly activeEvidenceRunIds: ReadonlySet<string>;
  readonly runs: readonly PassRun[];
  readonly observations: readonly Observation[];
  readonly stored: readonly StoredRecommendation[];
  readonly fetches: CompanyFetches;
  /**
   * The masked places each run touched on the company's surfaces, read from
   * the records of runs of workflows with a failure judging matched to no
   * step; absent for a run whose record was not read.
   */
  readonly touched: ReadonlyMap<string, ReadonlySet<string>>;
  /** Capability proof per ask. Null explicitly clears a proof awaiting retry. */
  readonly truths: ReadonlyMap<string, RecommendationTruth | null>;
  /** Measured triage, cause, and summary decided outside the write transaction, tied to their evidence run. */
  readonly causes?: ReadonlyMap<
    string,
    {
      readonly isProductProblem?: boolean;
      readonly cause: RecommendationCause | null;
      readonly summary?: string | null;
      readonly evidenceRunId: string | null;
    }
  >;
  readonly snapshot: BrandVaultSnapshot;
  readonly facts: FactIndex;
}): PassPlan {
  const groups = new Map<string, Observation[]>();
  for (const observation of input.observations) {
    const text = keyText(observation);
    groups.set(text, [...(groups.get(text) ?? []), observation]);
  }
  const stored = new Map(input.stored.map((row) => [keyText(row.key), row]));
  const texts = new Set([...groups.keys(), ...stored.keys()]);

  const upserts: RecommendationUpsert[] = [];
  const statusChanges: PassPlan['statusChanges'] = [];
  for (const text of texts) {
    const rawHits = groups.get(text) ?? [];
    const row = stored.get(text);
    const latestHit = rawHits.at(-1);
    // Keep find/choose hits on the newest ask version so an older ask cannot
    // lend hits or counts to a newer ask's proof.
    const hits =
      latestHit !== undefined && latestHit.scenarioId !== null
        ? rawHits.filter(
            (hit) =>
              hit.run.scenarioVersionId === latestHit.run.scenarioVersionId,
          )
        : rawHits;
    if (
      row === undefined &&
      hits.filter((hit) => !hit.existingOnly).length < RUNS_TO_RAISE
    )
      continue;
    const newest = hits.at(-1);
    const seen = seenFacts(newest, row, input.snapshot);
    if (seen === undefined) continue;
    const { key } = seen;
    const findOrChoose = key.scenarioId !== null;
    const reachedBy = reachedByOf(hits, row);
    const reached = reachedRuns(
      input.runs,
      key,
      reachedBy,
      hits,
      input.touched,
      input.workflows,
    );
    const hitRuns = hits.map((o) => o.run);

    const stage: RecommendationStage = !findOrChoose
      ? seen.surface === 'sign_up'
        ? 'sign_up'
        : 'use'
      : hits.length === 0 && row !== undefined
        ? row.stage
        : hits.some(
              (o) =>
                o.run.namedProduct || input.fetches.get(o.run.runId) === true,
            )
          ? 'choose'
          : 'find';

    const checkedTruth =
      key.scenarioId === null ? null : input.truths.get(text);
    const truth =
      checkedTruth === undefined ? (row?.truth ?? null) : checkedTruth;
    // For find and choose, the cause is decided only once the row is proven
    // true: until then it may never be shown.
    const modelCause = input.causes?.get(text);
    const modelCauseValid =
      modelCause !== undefined &&
      (modelCause.evidenceRunId !== null
        ? input.activeEvidenceRunIds.has(modelCause.evidenceRunId)
        : row !== undefined &&
          row.observations.some((o) =>
            input.activeEvidenceRunIds.has(o.runId),
          ));
    const summary =
      modelCauseValid && modelCause.summary != null
        ? modelCause.summary
        : row?.lastPass.summary;
    const dismissed =
      modelCauseValid && modelCause.isProductProblem !== undefined
        ? !modelCause.isProductProblem
        : row?.lastPass.dismissed;
    const lastPass: RecommendationLastPass = {
      pairs: pairCounts(reached, hitRuns),
      daysSeen: new Set(
        hitRuns.map((run) => run.endedAt.toISOString().slice(0, 10)),
      ).size,
      // A quiet stored row keeps its products: the headline names them.
      choices:
        hits.length === 0 && row !== undefined
          ? mergeChoiceCounts(row.lastPass.choices)
          : choiceCounts(hits),
      choseProduct: findOrChoose ? choseProduct(reached, input.snapshot) : [],
      step: seen.step,
      reachedBy,
      productName: seen.productName,
      topic: findOrChoose ? seen.topic : null,
      displayPlace: seen.displayPlace,
      request: seen.request,
      reply: seen.reply,
      quote: seen.quote,
      ...(summary === undefined ? {} : { summary }),
      ...(dismissed === true ? { dismissed: true } : {}),
    };
    const cause =
      row?.cause ??
      (findOrChoose && truth?.verdict !== 'proven'
        ? null
        : (decideCause({
            hits,
            findOrChoose,
            fetches: input.fetches,
            snapshot: input.snapshot,
            facts: input.facts,
          }) ?? (modelCauseValid ? modelCause.cause : null)));
    const hitEnds = hitRuns.map((run) => run.endedAt.getTime());
    const firstSeenAt = row?.firstSeenAt ?? new Date(Math.min(...hitEnds));
    const lastSeenAt = new Date(
      Math.max(...hitEnds, row?.lastSeenAt.getTime() ?? -Infinity),
    );
    // This pass's hitting runs, plus the stored ones of every pair that hit
    // before and not in this window: Fixed needs clean runs from every pair
    // that hit it, so no pair is forgotten when its hits age out.
    const hitPairs = new Set(hitRuns.map((run) => run.agentModelId));
    const hitIds = new Set(hitRuns.map((run) => run.runId));
    const observations = [
      ...hits.map((o) => ({
        runId: o.run.runId,
        seq: o.seq,
        agentModelId: o.run.agentModelId,
      })),
      ...(row?.observations ?? []).filter(
        (o) =>
          !hitIds.has(o.runId) &&
          (row?.superseded !== undefined ||
            row?.lastSeenAt.getTime() === lastSeenAt.getTime() ||
            !hitPairs.has(o.agentModelId)),
      ),
    ];

    upserts.push({
      key,
      ...(row?.legacyPlace === undefined ? {} : { legacyId: row.id }),
      ...(row?.superseded === undefined
        ? {}
        : {
            superseded: row.superseded.map((one) => ({ ...one, kept: row.id })),
          }),
      stage,
      surface: seen.surface,
      firstSeenAt,
      lastSeenAt,
      lastPass,
      observations,
      cause,
      truth,
      hitRunIds: hitRuns.map((run) => run.runId),
      reachedRunIds: reached.map((run) => run.runId),
    });

    if (row !== undefined) {
      const change = decideStatus({
        status: row.status,
        statusChangedAt: row.statusChangedAt,
        lastSeenAt: row.lastSeenAt,
        hitPairs: new Set(
          row.observations
            .filter((o) => input.activeEvidenceRunIds.has(o.runId))
            .map((o) => o.agentModelId)
            .filter((id) => input.activePairIds.has(id)),
        ),
        hits: hitRuns.filter((run) =>
          input.activePairIds.has(run.agentModelId),
        ),
        reached: reached.filter((run) =>
          input.activePairIds.has(run.agentModelId),
        ),
      });
      if (change !== undefined) statusChanges.push({ id: row.id, change });
    }
  }
  return { upserts, statusChanges };
}

/**
 * The runs whose records the pass reads to see the places they requested, decided per recommendation so one row's step match never
 * stops a read another row needs: for each use key's contributing workflows,
 * every run when the key has a failure judging matched to no step there,
 * else runs on a version none of the key's step matches belong to (a rebuilt
 * workflow, whose positional step keys mean nothing for the old step).
 */
export function runsNeedingRecords(
  runs: readonly PassRun[],
  observations: readonly Observation[],
  stored: readonly StoredRecommendation[],
  workflows: WorkflowFacts,
): string[] {
  type Known = { place: string; stepless: boolean; versions: Set<string> };
  const perKey = new Map<string, Map<string, Known>>();
  const note = (
    key: RecommendationKey,
    workflowId: string,
    workflowVersionId: string | null,
    stepKey: string | null,
  ) => {
    const text = keyText(key);
    const workflows = perKey.get(text) ?? new Map<string, Known>();
    const known = workflows.get(workflowId) ?? {
      place: key.place,
      stepless: false,
      versions: new Set<string>(),
    };
    if (stepKey === null || workflowVersionId === null) known.stepless = true;
    else known.versions.add(workflowVersionId);
    workflows.set(workflowId, known);
    perKey.set(text, workflows);
  };
  for (const o of observations)
    if (o.scenarioId === null && o.run.workflowId !== null)
      note(
        o,
        o.run.workflowId,
        o.run.workflowVersionId,
        o.step?.stepKey ?? null,
      );
  for (const row of stored)
    for (const entry of row.lastPass.reachedBy)
      note(row.key, entry.workflowId, entry.workflowVersionId, entry.stepKey);
  const keys = [...perKey.values()];
  return runs
    .filter((run) =>
      keys.some((byWorkflow) => {
        const { workflowId, workflowVersionId } = run;
        const known =
          workflowId === null ? undefined : byWorkflow.get(workflowId);
        return (
          known !== undefined &&
          (known.stepless ||
            workflowVersionId === null ||
            !known.versions.has(workflowVersionId) ||
            (isHttpPlace(known.place) &&
              !reachedRequest(run, known.place, workflows)))
        );
      }),
    )
    .map((run) => run.runId);
}

/**
 * The key and the facts of its newest hitting run, or the stored row's when
 * no run hit it this pass; undefined when neither exists.
 */
function seenFacts(
  newest: Observation | undefined,
  row: StoredRecommendation | undefined,
  snapshot: BrandVaultSnapshot,
) {
  if (newest !== undefined)
    return {
      key: {
        whatHappened: newest.whatHappened,
        place: newest.place,
        scenarioId: newest.scenarioId,
      },
      surface: newest.surface,
      displayPlace: newest.displayPlace,
      step: newest.step ?? row?.lastPass.step ?? null,
      productName: productName(snapshot, newest.run.productKey),
      topic: newest.run.topic,
      askText: newest.run.askText ?? row?.lastPass.askText ?? null,
      request: newest.request,
      reply: newest.reply,
      quote: newest.quote,
    };
  if (row === undefined) return undefined;
  const display =
    row.key.scenarioId !== null && row.key.place.startsWith('product:')
      ? productPlace(snapshot, row.key.place.slice('product:'.length))
      : undefined;
  return {
    key: row.key,
    surface: display?.surface ?? row.surface,
    displayPlace:
      display?.place ??
      row.lastPass.displayPlace ??
      (row.key.scenarioId === null ? undefined : row.legacyPlace),
    step: row.lastPass.step,
    productName: row.lastPass.productName,
    topic: row.lastPass.topic,
    askText: row.lastPass.askText ?? null,
    request: row.lastPass.request,
    reply: row.lastPass.reply,
    quote: row.lastPass.quote,
  };
}

/**
 * Every workflow and step the key's hits came from, this pass's and the
 * stored row's: one place can fail in several workflows, and a quiet pass
 * still needs to know who reached it.
 */
function reachedByOf(
  hits: readonly Observation[],
  row: StoredRecommendation | undefined,
): RecommendationLastPass['reachedBy'] {
  const all = new Map<string, RecommendationLastPass['reachedBy'][number]>();
  const keyOf = (entry: RecommendationLastPass['reachedBy'][number]) =>
    `${entry.workflowId}\n${entry.workflowVersionId ?? ''}\n${entry.stepKey ?? ''}`;
  for (const entry of row?.lastPass.reachedBy ?? [])
    all.set(keyOf(entry), entry);
  for (const o of hits) {
    if (o.scenarioId !== null || o.run.workflowId === null) continue;
    const stepKey = o.step?.stepKey ?? null;
    const entry = {
      workflowId: o.run.workflowId,
      // A step key is tied to its version; with no step the record decides.
      workflowVersionId: stepKey === null ? null : o.run.workflowVersionId,
      stepKey,
    };
    all.set(keyOf(entry), entry);
  }
  return [...all.values()];
}

/**
 * Runs that reached the key's place, the hitting runs always:
 * - a find or choose problem: runs of its ask whose final choice judging
 *   answered at today's version (an unknown choice is no clean evidence);
 * - a use problem: runs of a contributing workflow version that reached its
 *   step (step keys are assigned by position, so only within that version);
 *   runs of the workflow's other versions, or of a failure judging matched
 *   to no step, whose record shows a request to that masked place; in
 *   both, only runs whose failure kinds judging answered at today's version
 *   (an unknown result is no clean evidence). A run whose record was not read never
 *   counts as having reached it.
 */
function reachedRuns(
  runs: readonly PassRun[],
  key: RecommendationKey,
  reachedBy: RecommendationLastPass['reachedBy'],
  hits: readonly Observation[],
  touched: ReadonlyMap<string, ReadonlySet<string>>,
  workflows: WorkflowFacts,
): PassRun[] {
  const hitIds = new Set(hits.map((o) => o.run.runId));
  return runs.filter((run) => {
    if (hitIds.has(run.runId)) return true;
    if (key.scenarioId !== null) {
      const hitVersion = hits[0]?.run.scenarioVersionId;
      return (
        run.scenarioId === key.scenarioId &&
        (hitVersion === undefined || run.scenarioVersionId === hitVersion) &&
        choicePlace(run.productKey) === key.place &&
        run.choiceJudged
      );
    }
    // A run whose failures or outcome judging could not answer is unknown,
    // never clean: with no outcome, a failure at the place is neither
    // blocked nor recovered, so it raised no hit.
    if (
      !run.failuresJudged ||
      run.outcome === null ||
      hostlessRequest(key.place)
    )
      return false;
    if (
      run.failures.some((failure) => {
        if (failure.subjectPlace === null || !eligibleFailure(failure))
          return false;
        const place = maskedPlace(failure.subjectPlace);
        return (
          place === key.place ||
          (hostlessRequest(place) && place === requestWithoutHost(key.place))
        );
      })
    )
      return false;
    return reachedBy.some((entry) => {
      if (run.workflowId !== entry.workflowId) return false;
      const { stepKey } = entry;
      // On the version the step key belongs to, the matched step decides;
      // with no step, or on another version (a rebuilt workflow), the run's
      // record must show a request to the same masked place.
      if (stepKey !== null && run.workflowVersionId === entry.workflowVersionId)
        return isHttpPlace(key.place)
          ? reachedRequest(run, key.place, workflows, stepKey) ||
              touched.get(run.runId)?.has(key.place) === true
          : run.stepsReached.some((reached) => reached.stepKey === stepKey);
      return touched.get(run.runId)?.has(key.place) === true;
    });
  });
}

function isHttpPlace(place: string): boolean {
  return /^[A-Z]+ [^ /]+\//.test(place);
}

function reachedRequestPlace(
  run: PassRun,
  reached: PassRun['stepsReached'][number],
  workflows: WorkflowFacts,
): string | undefined {
  if (run.workflowVersionId === null) return undefined;
  const match = workflows.contents
    .get(run.workflowVersionId)
    ?.steps.find((step) => step.key === reached.stepKey)
    ?.alternatives.find(
      (alternative) => alternative.key === reached.alternativeKey,
    )?.match;
  return match?.kind === 'request'
    ? maskedPlace(`${match.method} ${match.host}${match.path}`)
    : undefined;
}

/** Same-version step evidence must identify the actual request alternative. */
function reachedRequest(
  run: PassRun,
  place: string,
  workflows: WorkflowFacts,
  stepKey?: string,
): boolean {
  return run.stepsReached.some(
    (reached) =>
      (stepKey === undefined || reached.stepKey === stepKey) &&
      reachedRequestPlace(run, reached, workflows) === place,
  );
}

function pairCounts(
  reached: readonly PassRun[],
  hits: readonly PassRun[],
): RecommendationLastPass['pairs'] {
  const pairs = new Map<string, { reached: number; hit: number }>();
  for (const run of reached) {
    const pair = pairs.get(run.agentModelId) ?? { reached: 0, hit: 0 };
    pair.reached += 1;
    pairs.set(run.agentModelId, pair);
  }
  for (const run of hits) {
    const pair = pairs.get(run.agentModelId) ?? { reached: 0, hit: 0 };
    pair.hit += 1;
    pairs.set(run.agentModelId, pair);
  }
  return [...pairs].map(([agentModelId, counts]) => ({
    agentModelId,
    ...counts,
  }));
}

export function mergeChoiceCounts(
  entries: readonly { readonly product: string; readonly runs: number }[],
): RecommendationLastPass['choices'] {
  const counts = new Map<
    string,
    { runs: number; forms: Map<string, number> }
  >();
  for (const { product, runs } of entries) {
    const trimmed = product.trim();
    if (trimmed.length === 0 || runs <= 0) continue;
    const key = trimmed.toLowerCase();
    const entry = counts.get(key) ?? { runs: 0, forms: new Map() };
    entry.runs += runs;
    entry.forms.set(trimmed, (entry.forms.get(trimmed) ?? 0) + runs);
    counts.set(key, entry);
  }
  return [...counts.values()]
    .map(({ runs, forms }) => {
      const [product = ''] = [...forms.entries()].sort(
        (a, b) =>
          b[1] - a[1] ||
          Number(a[0] === a[0].toLowerCase()) -
            Number(b[0] === b[0].toLowerCase()) ||
          a[0].localeCompare(b[0]),
      )[0] ?? [''];
      return { product, runs };
    })
    .sort((a, b) => b.runs - a.runs || a.product.localeCompare(b.product));
}

function choiceCounts(
  hits: readonly Observation[],
): RecommendationLastPass['choices'] {
  return mergeChoiceCounts(
    hits.flatMap((o) =>
      o.chosen === null ? [] : [{ product: o.chosen, runs: 1 }],
    ),
  );
}

/** Per pair, runs of the ask that chose the company's product: contrast. */
function choseProduct(
  reached: readonly PassRun[],
  snapshot: BrandVaultSnapshot,
): RecommendationLastPass['choseProduct'] {
  const pairs = new Map<string, { runs: number; chose: number }>();
  for (const run of reached) {
    const pair = pairs.get(run.agentModelId) ?? { runs: 0, chose: 0 };
    pair.runs += 1;
    if (
      (run.finalChoice?.kind === 'workspace_product' &&
        run.finalChoice.key === run.productKey) ||
      (run.finalChoice?.kind === 'unlisted' &&
        isTargetProductChoice(
          snapshot,
          run.finalChoice.unlistedName,
          run.productKey,
        ))
    )
      pair.chose += 1;
    pairs.set(run.agentModelId, pair);
  }
  return [...pairs].map(([agentModelId, counts]) => ({
    agentModelId,
    ...counts,
  }));
}
