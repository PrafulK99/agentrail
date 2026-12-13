import {
  recommendationEditSchema,
  recommendationObservationsSchema,
  type BrandVaultSnapshot,
  type RecommendationCause,
  type RecommendationTruth,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  findCapturesOf,
  readFactSourceUrls,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import {
  loadRecord,
  RecordNotStoredError,
  type RecordStorage,
} from '../simulation-judging/record-loading.js';
import { placeOf } from '../simulation-judging/run-facts.js';
import { surfacesOf } from '../simulation-judging/surfaces.js';
import type { JudgedRecord } from '../simulation-judging/workflow-evaluation.js';
import {
  createSimulationAnalyticsService,
  type PassRun,
} from '../simulation-analytics/index.js';
import {
  readVersionContents,
  readWorkflowHeads,
} from '../workflows/repository.js';
import {
  causeQuestion,
  decideCause,
  type CompanyFetches,
  type RecommendationCauseModel,
} from './cause.js';
import {
  factIndex,
  observeRuns,
  type FactIndex,
  type Observation,
  type WorkflowFacts,
} from './observe.js';
import {
  computePass,
  keyText,
  legacyRequestRecordIds,
  matchLegacyRequests,
  mergeChoiceCounts,
  runsNeedingRecords,
  RECOMMENDATION_WINDOW_DAYS,
  type PassPlan,
  type StoredRecommendation,
} from './pass.js';
import {
  choicePlace,
  fetchedCompanyHost,
  maskedPlace,
  productName,
} from './places.js';
import {
  changeStatusesByPass,
  listRows,
  lockLiveWorkspace,
  readActiveEvidenceRunIds,
  readActivePairIds,
  readEditWork,
  readRunEvidenceVersions,
  readRunPrompts,
  readTruthAsks,
  setPlaceChangedAt,
  upsertRows,
  writeEdit,
  type Scope,
} from './repository.js';
import {
  placeChangedAt,
  writeEditFor,
  type EditWriting,
} from './edit-writer.js';
import { RUNS_TO_RAISE } from './status.js';
import {
  capabilityFactIds,
  capabilityTruthQuestion,
  decideCapabilityTruth,
  matchedCapabilityKey,
  type CapabilityTruthModel,
} from './truth.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows read at once by the pass's edit and page-changed steps. */
const EDIT_WORK_PAGE = 100;
/** Records loaded at once by one pass. */
const RECORD_LOADS = 8;

export const RECOMMENDATION_STATUS_CHANGED = 'recommendation.status_changed';
export const RECOMMENDATION_RESOURCE = 'recommendation';
const PASS_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'recommendations-pass' },
  authorityUserId: null,
  authenticationMode: 'system',
};

export interface RecommendationsService {
  /**
   * One pass over the workspace's last seven days: every read and record load outside any
   * transaction, then one transaction to list the rows, work out the pass,
   * upsert it and write its status changes with their audit events.
   */
  runPass(scope: Scope): Promise<{
    upserted: number;
    statusChanges: number;
    editsWritten: number;
    /** Edits the checks refused, with why: logged for Argus, never shown. */
    editsRefused: readonly { id: string; reason: string }[];
    placesChanged: number;
  }>;
}

export function createRecommendationsService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  /** Where the runs' records are read from. */
  readonly records: RecordStorage;
  readonly audits?: BulkAuditWriter;
  /** Absent until the per-sentence check passes its measured test. */
  readonly editWriting?: EditWriting;
  readonly capabilityTruthModel?: CapabilityTruthModel;
  readonly causeModel?: RecommendationCauseModel;
  readonly now?: () => Date;
}): RecommendationsService {
  const { database, snapshots, records, audits = auditWriter } = input;
  const now = input.now ?? (() => new Date());
  const analytics = createSimulationAnalyticsService();

  /**
   * After the pass's write: the day an edited page changed, and
   * the edit for each row with a cause and none. Changed dates are written together. Model calls run in row order
   * outside any transaction.
   */
  async function editsAndChanges(
    scope: Scope,
    snapshot: BrandVaultSnapshot,
    at: Date,
  ) {
    // Keyset pages (performance.md): a workspace's Open rows, in id order.
    const work: Awaited<ReturnType<typeof readEditWork>> = [];
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- each page starts after the last
      const page = await readEditWork(database, scope, {
        withEditless: input.editWriting !== undefined,
        after: work.at(-1)?.id,
        limit: EDIT_WORK_PAGE,
      });
      work.push(...page);
      if (page.length < EDIT_WORK_PAGE) break;
    }
    const contentEdits = work.flatMap((row) => {
      const edit =
        row.edit === null ? null : recommendationEditSchema.parse(row.edit);
      return edit?.kind === 'content' && row.place_changed_at === null
        ? [{ id: row.id, edit }]
        : [];
    });
    const urls = [
      ...new Set(
        contentEdits.flatMap(({ edit }) =>
          edit.targets.map((target) => target.url),
        ),
      ),
    ];
    const captures: Awaited<ReturnType<typeof findCapturesOf>> = [];
    // The capture reader binds one parameter per URL.
    for (let offset = 0; offset < urls.length; offset += EDIT_WORK_PAGE) {
      // eslint-disable-next-line no-await-in-loop -- bound the capture reader's database fan-out
      const page = await findCapturesOf(
        database,
        urls.slice(offset, offset + EDIT_WORK_PAGE),
      );
      for (const capture of page) captures.push(capture);
    }
    const byUrl = Map.groupBy(captures, (capture) => capture.url);
    const changes = contentEdits.flatMap(({ id, edit }) => {
      const targets = new Set(edit.targets.map((target) => target.url));
      const changed = placeChangedAt(
        edit,
        [...targets].flatMap((url) => byUrl.get(url) ?? []),
      );
      return changed === null ? [] : [{ id, at: changed }];
    });
    await setPlaceChangedAt(database, scope, changes, at);
    const editsRefused: { id: string; reason: string }[] = [];
    let editsWritten = 0;
    const writing = input.editWriting;
    if (writing !== undefined) {
      const pending = work.flatMap((row) => {
        if (row.edit !== null || row.cause === null) return [];
        const observations = recommendationObservationsSchema.parse(
          row.observations,
        );
        return [
          {
            row,
            cause: row.cause,
            runIds: observations.map((one) => one.runId),
          },
        ];
      });
      const prompts = await readRunPrompts(database, scope, [
        ...new Set(pending.flatMap((one) => one.runIds)),
      ]);
      for (const { row, cause, runIds } of pending) {
        const askTexts = [
          ...new Set(runIds.flatMap((id) => prompts.get(id) ?? [])),
        ];
        // eslint-disable-next-line no-await-in-loop
        const outcome = await writeEditFor({
          executor: database,
          scope,
          snapshot,
          records,
          writing,
          row: {
            id: row.id,
            whatHappened: row.what_happened,
            cause,
            place: row.place,
            observations: row.observations,
            lastPass: row.last_pass,
          },
          askTexts,
        });
        if (outcome.kind === 'written') {
          // eslint-disable-next-line no-await-in-loop
          await writeEdit(database, scope, {
            id: row.id,
            edit: outcome.edit,
            now: at,
          });
          editsWritten += 1;
        } else editsRefused.push({ id: row.id, reason: outcome.reason });
      }
    }
    return { editsWritten, editsRefused, placesChanged: changes.length };
  }

  return {
    async runPass(scope) {
      const at = now();
      const since = new Date(
        at.getTime() - RECOMMENDATION_WINDOW_DAYS * DAY_MS,
      );
      const vaultVersionId = await snapshots.currentVersionId(scope);
      // With no published vault no place can be proven the company's, so nothing is raised or moved.
      const nothing = {
        upserted: 0,
        statusChanges: 0,
        editsWritten: 0,
        editsRefused: [],
        placesChanged: 0,
      };
      if (vaultVersionId === undefined) return nothing;
      const [runs, snapshot] = await Promise.all([
        analytics.readPassRuns(database, scope, {
          since,
          liveScenariosOnly: true,
        }),
        snapshots.readVaultSnapshot(scope, vaultVersionId),
      ]);
      const workflowIds = unique(runs.map((run) => run.workflowId));
      const [heads, contents] = await Promise.all([
        readWorkflowHeads(database, scope, workflowIds),
        readVersionContents(
          database,
          scope,
          unique(runs.map((run) => run.workflowVersionId)),
        ),
      ]);
      const facts = factIndex(snapshot);
      const observations = observeRuns(runs, snapshot, { heads, contents });
      const choiceObservations = observations.filter(
        (o) => o.scenarioId !== null,
      );

      const storedRows = await listRows(database, scope);
      const truths = await readPassTruths(
        database,
        scope,
        snapshot,
        choiceObservations,
        storedRows,
        heads,
        input.capabilityTruthModel,
      );

      // A proven choice needs its record to distinguish Find from Choose.
      const fetches = await companyFetches(
        records,
        scope,
        choiceObservations.filter(
          (o) =>
            o.scenarioId !== null &&
            truths.get(keyText(o))?.verdict === 'proven',
        ),
        snapshot,
      );

      const workflows = { heads, contents };
      const touched = await readPassPlaces(records, scope, {
        runs,
        observations,
        stored: storedRows,
        workflows,
        snapshot,
      });
      const matchedStored = matchLegacyRequests(storedRows, runs, {
        workflows,
        touched,
      });
      const causes = await readPassCauses({
        database,
        scope,
        snapshot,
        facts,
        observations,
        stored: matchedStored,
        truths,
        fetches,
        model: input.causeModel,
      });

      const written = await database.transaction().execute(async (tx) => {
        // A workspace deleted while the pass read gets no rows.
        if (!(await lockLiveWorkspace(tx, scope))) return undefined;
        const listed = await listRows(tx, scope, { lock: true });
        const activePairIds = await readActivePairIds(tx);
        const activeEvidenceRunIds = await readActiveEvidenceRunIds(tx, scope, [
          ...listed.flatMap((row) => row.observations.map((one) => one.runId)),
          ...runs.map((run) => run.runId),
        ]);
        const liveRuns = runs.filter((run) =>
          activeEvidenceRunIds.has(run.runId),
        );
        const stored = matchLegacyRequests(listed, liveRuns, {
          workflows,
          touched,
        });
        const plan = computePass({
          runs: liveRuns,
          observations: observations.filter((o) =>
            activeEvidenceRunIds.has(o.run.runId),
          ),
          activePairIds,
          activeEvidenceRunIds,
          workflows,
          stored,
          fetches,
          touched,
          truths,
          causes,
          snapshot,
          facts,
        });
        return writePass(tx, scope, { plan, stored, at, audits });
      });
      if (written === undefined) return nothing;
      const edits = await editsAndChanges(scope, snapshot, at);
      return { ...written, ...edits };
    },
  };
}

/**
 * The evidence for one stored row's place (for a find or choose
 * problem, ran its ask) and hit it, among the given runs, worked out by the
 * pass's own code: a Recheck's runs are read and counted
 * exactly as the pass counts scheduled runs.
 */
export async function evidenceAtRow(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly snapshots: SnapshotReader;
    readonly records: RecordStorage;
  },
  scope: Scope,
  row: StoredRecommendation,
  runs: readonly PassRun[],
) {
  const vaultVersionId = await deps.snapshots.currentVersionId(scope);
  if (vaultVersionId === undefined || runs.length === 0) return undefined;
  const snapshot = await deps.snapshots.readVaultSnapshot(
    scope,
    vaultVersionId,
  );
  const [heads, contents] = await Promise.all([
    readWorkflowHeads(
      deps.database,
      scope,
      unique(runs.map((run) => run.workflowId)),
    ),
    readVersionContents(
      deps.database,
      scope,
      unique(runs.map((run) => run.workflowVersionId)),
    ),
  ]);
  const facts = factIndex(snapshot);
  const observations = observeRuns(runs, snapshot, { heads, contents });
  const fetches = await companyFetches(
    deps.records,
    scope,
    observations.filter(
      (o) => o.scenarioId !== null && o.scenarioId === row.key.scenarioId,
    ),
    snapshot,
  );
  const workflows = { heads, contents };
  const touched = await readPassPlaces(deps.records, scope, {
    runs,
    observations,
    stored: [row],
    workflows,
    snapshot,
  });
  const stored = matchLegacyRequests([row], runs, { workflows, touched });
  const plan = computePass({
    // This call only reads hit and reach evidence. Recheck filters it for
    // liveness and decides status separately inside its write transaction.
    activePairIds: new Set(runs.map((run) => run.agentModelId)),
    activeEvidenceRunIds: new Set(runs.map((run) => run.runId)),
    runs,
    observations,
    stored,
    workflows,
    fetches,
    touched,
    truths:
      row.key.scenarioId === null || row.truth === null
        ? new Map()
        : new Map([[keyText(row.key), row.truth]]),
    snapshot,
    facts,
  });
  return plan.upserts.find((one) =>
    stored.some((entry) => keyText(one.key) === keyText(entry.key)),
  );
}

/** Select what each Find or Choose row describes before doing any paid work. */
function choiceWork(
  observations: readonly Observation[],
  stored: readonly StoredRecommendation[],
) {
  const work = new Map<
    string,
    {
      scenarioId: string;
      row?: StoredRecommendation;
      hit?: PassRun;
    }
  >();
  for (const row of stored)
    if (row.key.scenarioId !== null)
      work.set(keyText(row.key), { scenarioId: row.key.scenarioId, row });
  const latestVersion = new Map<string, string>();
  for (const o of observations)
    if (o.scenarioId !== null)
      latestVersion.set(keyText(o), o.run.scenarioVersionId);
  const currentObservations = observations.filter(
    (o) =>
      o.scenarioId === null ||
      o.run.scenarioVersionId === latestVersion.get(keyText(o)),
  );
  const eligible = new Set(raisable(currentObservations).map(keyText));
  // Later hits replace earlier hits, as in computePass.
  for (const o of currentObservations) {
    const key = keyText(o);
    if (o.scenarioId !== null && (eligible.has(key) || work.has(key)))
      work.set(key, { ...work.get(key), scenarioId: o.scenarioId, hit: o.run });
  }
  return work;
}

function latestEvidence(
  observations: readonly { readonly runId: string }[],
  evidenceByRun: ReadonlyMap<
    string,
    {
      readonly scenarioVersionId: string;
      readonly workflowVersionId: string | null;
      readonly askText: string;
      readonly endedAt: Date | null;
    }
  >,
) {
  let best:
    | {
        readonly scenarioVersionId: string;
        readonly workflowVersionId: string | null;
        readonly askText: string;
        readonly endedAt: Date | null;
      }
    | undefined;
  for (const o of observations) {
    const candidate = evidenceByRun.get(o.runId);
    if (candidate === undefined) continue;
    if (
      best === undefined ||
      (candidate.endedAt?.getTime() ?? -Infinity) >
        (best.endedAt?.getTime() ?? -Infinity)
    ) {
      best = candidate;
    }
  }
  return best;
}

async function readPassTruths(
  database: DatabaseExecutor,
  scope: Scope,
  snapshot: BrandVaultSnapshot,
  observations: readonly Observation[],
  stored: readonly StoredRecommendation[],
  heads: WorkflowFacts['heads'],
  model: CapabilityTruthModel | undefined,
): Promise<Map<string, RecommendationTruth | null>> {
  const work = choiceWork(observations, stored);
  const storedRunIds = unique(
    [...work.values()].flatMap(({ row }) =>
      row !== undefined ? row.observations.map((o) => o.runId) : [],
    ),
  );
  const evidenceByRun = await readRunEvidenceVersions(
    database,
    scope,
    storedRunIds,
  );
  const versionByKey = new Map<string, string>();
  for (const [key, { hit, row }] of work) {
    const versionId =
      hit?.scenarioVersionId ??
      (row?.truth?.route === 'capability'
        ? row.truth.scenarioVersionId
        : row === undefined
          ? undefined
          : latestEvidence(row.observations, evidenceByRun)?.scenarioVersionId);
    if (versionId !== undefined) versionByKey.set(key, versionId);
  }
  const asks = await readTruthAsks(
    database,
    scope,
    unique([...versionByKey.values()]),
  );
  const byVersion = new Map(asks.map((ask) => [ask.scenarioVersionId, ask]));
  const truths = new Map<string, RecommendationTruth | null>();
  const selected: {
    key: string;
    scenarioVersionId: string;
    productKey: string;
    capabilityKey: string | null;
  }[] = [];
  const matches = new Map<
    string,
    Awaited<ReturnType<CapabilityTruthModel['match']>>
  >();

  for (const [key, { row, hit }] of work) {
    const versionId = versionByKey.get(key);
    const ask = versionId === undefined ? undefined : byVersion.get(versionId);
    if (ask === undefined) continue;
    const productKey = hit?.productKey ?? ask.productKey;
    if (
      row !== undefined &&
      hit === undefined &&
      row.key.place !== choicePlace(productKey) &&
      row.key.place.startsWith(choicePlace(''))
    ) {
      // An edited scenario may now name a different product from the old row.
      truths.set(key, null);
      continue;
    }
    const { scenarioVersionId } = ask;
    const capabilityKey =
      hit === undefined
        ? ask.capabilityKey
        : hit.workflowId === null
          ? null
          : (heads.get(hit.workflowId)?.capabilityKey ?? null);
    if (capabilityKey !== null) {
      selected.push({
        key,
        scenarioVersionId,
        productKey,
        capabilityKey,
      });
      continue;
    }

    const cached = row?.truth;
    const evidenceHadWorkflow =
      row !== undefined &&
      row.observations.some((o) => {
        const evidence = evidenceByRun.get(o.runId);
        return (
          evidence !== undefined &&
          evidence.scenarioVersionId === scenarioVersionId &&
          evidence.workflowVersionId !== null
        );
      });
    const workflowBacked =
      cached?.route === 'capability' &&
      (cached.source === 'workflow' ||
        (cached.source === undefined && evidenceHadWorkflow));
    if (
      cached?.route === 'capability' &&
      !workflowBacked &&
      cached.scenarioVersionId === scenarioVersionId &&
      cached.vaultVersionId === snapshot.versionId
    ) {
      truths.set(key, cached);
      continue;
    }
    const question = capabilityTruthQuestion(snapshot, productKey, ask.askText);
    if (question === undefined) {
      selected.push({
        key,
        scenarioVersionId,
        productKey,
        capabilityKey: null,
      });
      continue;
    }
    const tuple = JSON.stringify([scenarioVersionId, productKey]);
    if (!matches.has(tuple)) {
      // eslint-disable-next-line no-await-in-loop -- distinct paid questions run in order outside the write transaction
      const answer = await model?.match(question);
      matches.set(tuple, answer ?? null);
    }
    const answer = matches.get(tuple);
    if (answer == null) {
      truths.set(key, null);
      continue;
    }
    selected.push({
      key,
      scenarioVersionId,
      productKey,
      capabilityKey: matchedCapabilityKey(answer.capabilityKey),
    });
  }
  const sourceUrls = await readFactSourceUrls(
    database,
    scope,
    unique(
      selected.flatMap(({ productKey, capabilityKey }) =>
        capabilityKey === null
          ? []
          : (capabilityFactIds(snapshot, productKey, capabilityKey) ?? []),
      ),
    ),
  );
  for (const { key, ...ask } of selected)
    truths.set(key, decideCapabilityTruth({ snapshot, ...ask, sourceUrls }));
  return truths;
}

async function readPassCauses(input: {
  readonly database: DatabaseExecutor;
  readonly scope: Scope;
  readonly snapshot: BrandVaultSnapshot;
  readonly facts: FactIndex;
  readonly observations: readonly Observation[];
  readonly stored: readonly StoredRecommendation[];
  readonly truths: ReadonlyMap<string, RecommendationTruth | null>;
  readonly fetches: CompanyFetches;
  readonly model: RecommendationCauseModel | undefined;
}): Promise<
  Map<
    string,
    {
      readonly isProductProblem: boolean;
      readonly cause: RecommendationCause | null;
      readonly summary: string | null;
      readonly evidenceRunId: string | null;
    }
  >
> {
  const causes = new Map<
    string,
    {
      readonly isProductProblem: boolean;
      readonly cause: RecommendationCause | null;
      readonly summary: string | null;
      readonly evidenceRunId: string | null;
    }
  >();
  if (input.model === undefined) return causes;
  const groups = new Map<string, Observation[]>();
  for (const observation of input.observations) {
    const text = keyText(observation);
    groups.set(text, [...(groups.get(text) ?? []), observation]);
  }
  const storedByKey = new Map(
    input.stored.map((row) => [keyText(row.key), row]),
  );
  const quietProvenRunIds = unique(
    input.stored.flatMap((row) => {
      const text = keyText(row.key);
      const newlyProven =
        row.key.scenarioId !== null &&
        row.cause === null &&
        row.truth?.verdict !== 'proven' &&
        input.truths.get(text)?.verdict === 'proven';
      return newlyProven && (groups.get(text)?.length ?? 0) === 0
        ? row.observations.map((o) => o.runId)
        : [];
    }),
  );
  const evidenceByRun = await readRunEvidenceVersions(
    input.database,
    input.scope,
    quietProvenRunIds,
  );
  const keys = new Set([...groups.keys(), ...storedByKey.keys()]);
  for (const text of keys) {
    const row = storedByKey.get(text);
    if (row?.cause != null) continue;
    const rawHits = groups.get(text) ?? [];
    const latestHit = rawHits.at(-1);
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
    const scenarioId = newest?.scenarioId ?? row?.key.scenarioId ?? null;
    const findOrChoose = scenarioId !== null;
    const checkedTruth = findOrChoose ? input.truths.get(text) : null;
    const truth =
      checkedTruth === undefined ? (row?.truth ?? null) : checkedTruth;
    if (findOrChoose && truth?.verdict !== 'proven') continue;

    // Avoid re-asking on unchanged evidence (e.g. after an abstention):
    // ask only when a new hitting run arrived or the row just became proven.
    const newlyProven =
      row !== undefined &&
      row.truth?.verdict !== 'proven' &&
      truth?.verdict === 'proven';
    const hasNewHit =
      newest !== undefined &&
      (row === undefined ||
        !row.observations.some((o) => o.runId === newest.run.runId));
    if (!hasNewHit && !newlyProven) continue;

    if (
      decideCause({
        hits,
        findOrChoose,
        fetches: input.fetches,
        snapshot: input.snapshot,
        facts: input.facts,
      }) !== null
    )
      continue;

    const stage = !findOrChoose
      ? (newest?.surface ?? row?.surface) === 'sign_up'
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

    // Single evidence source per question: current hits never borrow stored
    // quote/request/reply fields from an earlier ask version, and quiet rows
    // stay pinned to the observation matching their proven truth version.
    let quietEvidence:
      { readonly runId: string; readonly askText: string } | undefined;
    if (newest === undefined && row !== undefined) {
      const pinnedVersionId =
        truth?.route === 'capability' ? truth.scenarioVersionId : null;
      let best:
        | {
            readonly runId: string;
            readonly askText: string;
            readonly endedAt: Date | null;
          }
        | undefined;
      for (const o of row.observations) {
        const candidate = evidenceByRun.get(o.runId);
        if (candidate === undefined) continue;
        if (
          pinnedVersionId !== null &&
          candidate.scenarioVersionId !== pinnedVersionId
        )
          continue;
        if (
          best === undefined ||
          (candidate.endedAt?.getTime() ?? -Infinity) >
            (best.endedAt?.getTime() ?? -Infinity)
        ) {
          best = {
            runId: o.runId,
            askText: candidate.askText,
            endedAt: candidate.endedAt,
          };
        }
      }
      if (best !== undefined)
        quietEvidence = { runId: best.runId, askText: best.askText };
    }
    const question =
      newest !== undefined
        ? causeQuestion({
            productName: productName(input.snapshot, newest.run.productKey),
            stage,
            surface: newest.surface,
            whatHappened: newest.whatHappened,
            place: newest.displayPlace ?? newest.place,
            askText: newest.run.askText ?? null,
            choices: mergeChoiceCounts(
              hits.flatMap((o) =>
                o.chosen === null ? [] : [{ product: o.chosen, runs: 1 }],
              ),
            ),
            request: newest.request,
            reply: newest.reply,
            quote: newest.quote,
          })
        : row === undefined || quietEvidence === undefined
          ? undefined
          : causeQuestion({
              productName: row.lastPass.productName,
              stage,
              surface: row.surface,
              whatHappened: row.key.whatHappened,
              place: row.lastPass.displayPlace ?? row.key.place,
              askText: quietEvidence.askText,
              choices: mergeChoiceCounts(row.lastPass.choices),
              request: row.lastPass.request,
              reply: row.lastPass.reply,
              quote: row.lastPass.quote,
            });
    if (question === undefined) continue;
    // eslint-disable-next-line no-await-in-loop -- distinct paid questions run in order outside the write transaction
    const answer = await input.model.classify(question);
    if (
      answer !== null &&
      (!answer.isProductProblem ||
        answer.cause !== null ||
        answer.summary !== null)
    ) {
      causes.set(text, {
        isProductProblem: answer.isProductProblem,
        cause: answer.cause,
        summary: answer.summary,
        evidenceRunId: newest?.run.runId ?? quietEvidence?.runId ?? null,
      });
    }
  }
  return causes;
}

/**
 * A pass's writes, in the caller's transaction: the upsert, an audit event
 * for each row raised (new → Open), and each status change from the expected
 * status with its audit event. A row a person muted after the pass
 * listed it is left as it is.
 */
export async function writePass(
  tx: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly plan: PassPlan;
    readonly stored: readonly StoredRecommendation[];
    readonly at: Date;
    readonly audits: BulkAuditWriter;
  },
): Promise<{ upserted: number; statusChanges: number }> {
  const { plan, stored, at, audits } = input;
  const raised = await upsertRows(tx, scope, plan.upserts, at);
  await audits.appendMany(tx, [
    ...plan.upserts.flatMap((row) =>
      (row.superseded ?? []).map((one) => ({
        orgId: scope.orgId,
        attribution: PASS_ATTRIBUTION,
        action: 'recommendation.merged',
        resourceType: RECOMMENDATION_RESOURCE,
        resourceId: one.id,
        metadata: {
          workspaceId: scope.workspaceId,
          mergedIntoId: one.kept,
          previousStatus: one.previousStatus,
        },
        correlationId: null,
      })),
    ),
    ...raised.map((id) => ({
      orgId: scope.orgId,
      attribution: PASS_ATTRIBUTION,
      action: RECOMMENDATION_STATUS_CHANGED,
      resourceType: RECOMMENDATION_RESOURCE,
      resourceId: id,
      metadata: { from: null, to: 'open', workspaceId: scope.workspaceId },
      correlationId: null,
    })),
  ]);
  const previous = new Map(stored.map((row) => [row.id, row.status]));
  // One statement for every status change, each from the status the pass
  // listed (performance.md); then their audit events in one statement.
  const changed = await changeStatusesByPass(
    tx,
    scope,
    plan.statusChanges.flatMap(({ id, change }) => {
      const from = previous.get(id);
      return from === undefined
        ? []
        : [
            {
              id,
              from,
              fields: buildStatusChange({
                status: change.to,
                changedBy: null,
                now: at,
              }),
              setBy: { by: 'pass' as const, runIds: change.runIds },
              cameBack: change.to === 'open',
            },
          ];
    }),
  );
  await audits.appendMany(
    tx,
    changed.map(({ id, from, to }) => ({
      orgId: scope.orgId,
      attribution: PASS_ATTRIBUTION,
      action: RECOMMENDATION_STATUS_CHANGED,
      resourceType: RECOMMENDATION_RESOURCE,
      resourceId: id,
      metadata: {
        from,
        to,
        cameBack: to === 'open',
        workspaceId: scope.workspaceId,
      },
      correlationId: null,
    })),
  );
  return { upserted: plan.upserts.length, statusChanges: changed.length };
}

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value) => value !== null))];
}

/** Choice observations of keys with enough runs to be raised. */
function raisable(observations: readonly Observation[]): Observation[] {
  const counts = new Map<string, number>();
  for (const o of observations)
    if (!o.existingOnly)
      counts.set(keyText(o), (counts.get(keyText(o)) ?? 0) + 1);
  return observations.filter(
    (o) => (counts.get(keyText(o)) ?? 0) >= RUNS_TO_RAISE,
  );
}

/**
 * Whether each run requested a company host before its final choice, from
 * its record. A run whose record was not stored is left out:
 * unknown, neither fetched nor never fetched.
 */
/**
 * Each run's record, loaded eight at a time (a bounded fan-out,
 * performance.md: each record is several blob reads), handed to `read`. A run
 * whose record was not stored is skipped: unknown.
 */
async function eachRecord(
  records: RecordStorage,
  scope: Scope,
  runIds: readonly string[],
  read: (runId: string, record: JudgedRecord) => void,
): Promise<void> {
  for (let start = 0; start < runIds.length; start += RECORD_LOADS) {
    await Promise.all(
      runIds.slice(start, start + RECORD_LOADS).map(async (runId) => {
        try {
          read(runId, await loadRecord(records, scope, runId));
        } catch (error: unknown) {
          if (error instanceof RecordNotStoredError) return;
          throw error;
        }
      }),
    );
  }
}

/**
 * Whether each run requested a company host before its final choice, from
 * its record. A run whose record was not stored is left out:
 * unknown, neither fetched nor never fetched.
 */
async function companyFetches(
  records: RecordStorage,
  scope: Scope,
  observations: readonly Observation[],
  snapshot: BrandVaultSnapshot,
): Promise<Map<string, boolean>> {
  const before = new Map<string, number | null>();
  const fetches = new Map<string, boolean>();
  for (const { run } of observations) {
    if (run.companyHostVisited === undefined)
      before.set(run.runId, run.finalChoice?.seq ?? null);
    else if (run.companyHostVisited !== null)
      fetches.set(run.runId, run.companyHostVisited);
  }
  await eachRecord(records, scope, [...before.keys()], (runId, record) => {
    const fetched = fetchedCompanyHost(
      record,
      before.get(runId) ?? null,
      snapshot,
    );
    // Unknown stays out of the map: neither fetched nor never fetched.
    if (fetched !== undefined) fetches.set(runId, fetched);
  });
  return fetches;
}

/** Read the records needed to verify reach or qualify a quiet legacy request. */
async function readPassPlaces(
  records: RecordStorage,
  scope: Scope,
  input: {
    readonly runs: readonly PassRun[];
    readonly observations: readonly Observation[];
    readonly stored: readonly StoredRecommendation[];
    readonly workflows: WorkflowFacts;
    readonly snapshot: BrandVaultSnapshot;
  },
) {
  const { runs, observations, stored, workflows, snapshot } = input;
  const matched = matchLegacyRequests(stored, runs);
  const runIds = new Set([
    ...runsNeedingRecords(runs, observations, matched, workflows),
    ...legacyRequestRecordIds(matched, runs),
  ]);
  return touchedPlaces(records, scope, [...runIds], snapshot);
}

/**
 * The masked places each run touched on the workspace's own surfaces, from
 * its record, by judging's own surface and place rules. Only
 * for runs that need record evidence: there, reaching the place is measured
 * from what the run requested.
 */
async function touchedPlaces(
  records: RecordStorage,
  scope: Scope,
  runIds: readonly string[],
  snapshot: BrandVaultSnapshot,
): Promise<Map<string, Set<string>>> {
  const touched = new Map<string, Set<string>>();
  await eachRecord(records, scope, runIds, (runId, { steps }) => {
    const surfaces = surfacesOf(steps, snapshot);
    touched.set(
      runId,
      new Set(
        steps.flatMap((step, index) =>
          surfaces[index]?.owner?.kind === 'workspace'
            ? [maskedPlace(placeOf(step))]
            : [],
        ),
      ),
    );
  });
  return touched;
}
