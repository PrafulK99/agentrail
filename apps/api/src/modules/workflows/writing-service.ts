import {
  draftableCapabilities,
  gettingInReportSchema,
  jobReportSchema,
  readWorkflowContent,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotProduct,
  type SnapshotSurface,
  type WorkflowContent,
  type WorkflowProductStart,
} from '@agentrail/contracts';
import { hostOf } from '@agentrail/contracts/site';
import type { DatabaseRuntime } from '@agentrail/db';

import { shareLiveWorkspaceRow } from '../../access/access-context-repository.js';
import { auditWriter } from '../../audit/audit-writer.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { recordedHosts } from '../../domain/product-hosts.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';
import {
  findAttempt,
  loadAttemptRecord,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import {
  gettingStartedAccounts,
  gettingStartedKeyOf,
  isGettingStartedKey,
  jobPlaces,
  mixOrder,
  ownedGettingStarted,
  removedKeyOf,
  type GettingStartedWorkflow,
  type MixSlot,
} from '../scenarios/mix-order.js';
import { listAccountOrder } from '../scenarios/repository.js';
import type { RecordStorage } from '../simulation-judging/record-loading.js';
import {
  loadRecord,
  type JudgedRecord,
} from '../simulation-judging/workflow-evaluation.js';
import {
  attemptsEndedAt,
  gettingInAttempts,
  newestJobAttempts,
  surfacesWithLogin,
} from './attempt-evidence-repository.js';
import {
  isLiveWorkspace,
  listRemovedSurfaces,
  listStarters,
  lockWorkflowStore,
  type Scope,
} from './repository.js';
import { goalContent, goalLine } from './goal-writing.js';
import {
  archiveManagedWorkflow,
  deleteWorkflowScenarios,
} from './management-repository.js';
import { versionInUse } from './version-in-use.js';
import { whatToWrite, type WhatToWrite } from './what-to-write.js';
import {
  archiveGeneratedGoals,
  archiveGeneratedWorkflows,
  findPairWorkflows,
  findRunWritingSource,
  insertPairWorkflows,
  insertWrittenVersions,
  listPairVersions,
  insertRewordedVersion,
  moveGeneratedWorkflow,
  readWritingState,
  type PairVersionRow,
  type WrittenVersionRow,
} from './writing-repository.js';
import {
  locatedEvents,
  recordEvents,
  reportLines,
  surfaceWords,
  type ProductReach,
  type WriterEvent,
} from './workflow-writing.js';

/**
 * Generation's side of workflows from attempts:
 * for each job on each surface of the mix, what to write by the
 * one table (`whatToWrite`), the evidence a writer step reads, and the
 * store. Every decision is read from the database each run, so two events
 * for the same state do the work once and find nothing due the second time.
 */

/** A job on a surface, as the store's answer names it. */
export function pairKeyOf(pair: {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
}): string {
  return `${pair.productKey}\n${pair.capabilityKey}\n${pair.surface}`;
}

/** One job on one surface, as this run plans it. Plain data: it is step state. */
export interface PlannedPair {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  /** The live workflow, or null when this run creates it. */
  readonly workflowId: string | null;
  readonly gettingStarted: boolean;
  readonly jobText: string;
  /** The outcome a version of this job already holds; null until the goal writer gives one. */
  readonly outcome: string | null;
  /** The pair gets its goal version this run (no version yet). */
  readonly goal: boolean;
  /** Read with the goal as the version in use when `goal` is set. */
  readonly write: WhatToWrite;
  readonly evidence: 'job' | 'getting_in';
  /** The version in use is proven: a draft that is not stays unwritten. */
  readonly inUseProven: boolean;
  /** The job has a docs step, and the version in use has no steps. */
  readonly docsFallback: boolean;
  readonly productStart: WorkflowProductStart;
}

/** A job the goal writer is asked about once, for all its surfaces. */
export interface GoalJob {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly job: string;
  /** The company's name as its Brand Vault spells it. */
  readonly company?: string;
  readonly line: string;
  readonly wants?: string;
  readonly needsFirst?: string;
  readonly gettingStarted: boolean;
}

export interface WritingPlan {
  readonly pairs: readonly PlannedPair[];
  readonly goals: readonly GoalJob[];
}

/** What a writer step reads for one attempt: the events and the report lines. */
export type WriterEvidence =
  | {
      readonly kind: 'evidence';
      readonly mode: 'recording' | 'located';
      readonly events: readonly WriterEvent[];
      readonly report: readonly string[];
      readonly record: JudgedRecord | null;
      readonly attemptResult: 'done' | 'located';
    }
  /**
   * The record or its report is not there, or offers nothing on the
   * surface. `ours`: a failure of ours (reported), not what the agent did.
   */
  | { readonly kind: 'none'; readonly reason: string; readonly ours: boolean };

export interface WrittenGoal {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly title: string;
  readonly outcome: string;
  readonly starter: string | null;
}

export interface WrittenFromAttempt {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  readonly content: WorkflowContent;
  readonly basis: 'proven' | 'grounded';
  readonly provenAttemptId: string | null;
}

export interface StoredVersions {
  /** Versions with steps, stored gating: each is asked for a gate. */
  readonly gating: readonly string[];
  /** Versions with no steps: each sends `workflows/version.ready`. */
  readonly notGated: readonly string[];
  readonly archived: number;
  /** Each pair's live workflow after the store, by `line\njob\nsurface`. */
  readonly workflows: Readonly<Record<string, string>>;
}

/**
 * The workflow moving up writes for, from the run judged done on its version
 * in use. Plain data: it is step state.
 */
export interface RunPair {
  readonly workflowId: string;
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  readonly jobText: string;
  readonly outcome: string;
  /** The version the run ran, still the one in use when planned. */
  readonly versionInUseId: string;
  readonly productStart: WorkflowProductStart;
}

export interface WorkflowWritingService {
  plan(
    scope: Scope,
    versionId: string,
    options: {
      /** Write from attempts and the docs; false at the first publish (goals only). */
      readonly evidence: boolean;
      /** Only this workflow (the one-sentence add, a regenerate's settle). */
      readonly workflowId?: string;
    },
  ): Promise<WritingPlan>;
  /**
   * Moves each generated getting-started workflow to its account's line
   * when the line changed (the company's main line, 2026-11-21), so a
   * workspace keeps one, with its versions and scenarios. One a person
   * edited stays where it is. Runs before `plan`.
   */
  moveGettingStarted(
    scope: Scope,
    versionId: string,
  ): Promise<{
    readonly moved: number;
    /** The reworded versions in use at once (ready, or with no steps): asks due. */
    readonly notGated: readonly string[];
    /** Generated getting starteds for a surface research no longer holds, archived. */
    readonly archived: number;
  }>;
  /**
   * Archives each generated workflow whose job is no longer on its surface
   * in this vault version (`jobGoneWorkflows`), with the asks generation
   * wrote for it and no person changed, so they stop running before this
   * run's mix is read. Runs before `plan`.
   */
  archiveJobsGone(
    scope: Scope,
    versionId: string,
  ): Promise<{
    readonly archived: number;
    /** The generated asks archived with them. */
    readonly asksArchived: number;
  }>;
  evidence(
    scope: Scope,
    versionId: string,
    pair: PlannedPair,
  ): Promise<WriterEvidence>;
  store(
    scope: Scope,
    input: {
      readonly versionId: string;
      readonly model: string;
      readonly pairs: readonly PlannedPair[];
      readonly goals: readonly WrittenGoal[];
      readonly written: readonly WrittenFromAttempt[];
    },
  ): Promise<StoredVersions>;
  /** Whether moving up writes from this run, and for what. */
  runPlan(
    scope: Scope,
    ids: { readonly workflowId: string; readonly runId: string },
  ): Promise<
    | { readonly kind: 'write'; readonly pair: RunPair }
    | { readonly kind: 'nothing'; readonly reason: string }
  >;
  /** The run's record and its events on the workflow's surface. */
  runEvidence(
    scope: Scope,
    versionId: string,
    pair: RunPair,
    runId: string,
  ): Promise<
    | {
        readonly kind: 'evidence';
        readonly events: readonly WriterEvent[];
        readonly record: JudgedRecord;
      }
    | { readonly kind: 'none'; readonly reason: string; readonly ours: boolean }
  >;
  /**
   * Stores a version proven on the run's record, stored gating; nothing when
   * the version in use changed or one was already written from the run.
   */
  storeFromRun(
    scope: Scope,
    input: {
      readonly versionId: string;
      readonly model: string;
      readonly pair: RunPair;
      readonly runId: string;
      readonly content: WorkflowContent;
    },
  ): Promise<
    | { readonly kind: 'stored'; readonly versionId: string }
    | { readonly kind: 'nothing'; readonly reason: string }
  >;
}

/** Generation's own changes, by no person. */
const GENERATION_ATTRIBUTION = {
  caller: { type: 'system', ref: 'workflow-generation' },
  authorityUserId: null,
  authenticationMode: 'system',
} as const;

export function createWorkflowWritingService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  /** The attempt record store. */
  readonly records: RecordStorage;
  /** The job kind's own product hosts for an attempt row (`attemptKinds().job`). */
  readonly jobHosts: (
    row: NonNullable<Awaited<ReturnType<typeof findAttempt>>>,
  ) => Promise<readonly string[]>;
  readonly now?: () => Date;
}): WorkflowWritingService {
  const { database, snapshots, now = () => new Date() } = input;

  return {
    async plan(scope, versionId, options) {
      if (!(await isLiveWorkspace(database, scope)))
        return { pairs: [], goals: [] };
      const [
        snapshot,
        versions,
        attempts,
        gettingIn,
        logins,
        accountOrder,
        removed,
      ] = await Promise.all([
        snapshots.readVaultSnapshot(scope, versionId),
        listPairVersions(database, scope),
        newestJobAttempts(database, scope),
        gettingInAttempts(database, scope),
        surfacesWithLogin(database, scope),
        listAccountOrder(database, scope),
        listRemovedSurfaces(database, scope),
      ]);
      const byWorkflow = Map.groupBy(versions, (row) => row.workflowId);
      const workflows = [...byWorkflow.values()].flatMap((rows) => {
        const [first] = rows;
        return first === undefined ? [] : [{ first, rows }];
      });
      // An archived workflow is no one's: archiving removed its job from
      // its surface, so it is neither placed nor written again.
      const personWorkflows = workflows
        .filter(({ first }) => first.byPerson && !first.archived)
        .map(({ first }) => ({
          workflowId: first.workflowId,
          productKey: first.productKey,
          capabilityKey: first.capabilityKey,
          surface: first.surface,
        }));
      const gettingStartedWorkflows = gettingStartedWorkflowsOf(workflows);
      const slots = mixOrder({
        snapshot,
        pendingJobs: [],
        personWorkflows,
        accountOrder,
        removed,
        gettingStartedWorkflows,
      });
      const endedAt = await attemptsEndedAt(
        database,
        scope,
        versions.flatMap(({ content }) => {
          const from = readWorkflowContent(content).writtenFrom;
          return from?.kind === 'attempt' ? [from.attemptId] : [];
        }),
      );
      const gettingStartedKey = new Map(
        gettingStartedAccounts(
          snapshot,
          accountOrder,
          gettingStartedWorkflows,
        ).map((account) => [
          `${account.productKey}\n${account.accountKey}`,
          account.capabilityKey,
        ]),
      );
      const pairs = new Map<string, PlannedPair>();
      for (const slot of slots) {
        const place = placeOf(slot, snapshot, gettingStartedKey);
        if (place === undefined) continue;
        const key = `${place.productKey}\n${place.capabilityKey}\n${place.surface}`;
        if (pairs.has(key)) continue;
        if (
          options.workflowId !== undefined &&
          !(
            slot.kind === 'person_workflow' &&
            slot.workflowId === options.workflowId
          ) &&
          !workflows.some(
            ({ first }) =>
              first.workflowId === options.workflowId &&
              first.productKey === place.productKey &&
              first.capabilityKey === place.capabilityKey &&
              first.surface === place.surface,
          )
        )
          continue;
        const workflow = workflows.find(
          ({ first }) =>
            first.productKey === place.productKey &&
            first.capabilityKey === place.capabilityKey &&
            first.surface === place.surface &&
            !first.archived,
        );
        // A person removed the job from this surface: the mix does not add
        // it back (decided 2026-11-21).
        if (workflow === undefined && removed.has(key)) continue;
        const live = workflow?.rows ?? [];
        // A person's version stays in use until a person edits again, so
        // nothing is written beside it: a generated version there could
        // never be used, and could not turn ready beside a ready one.
        if (live.some(({ createdBy }) => createdBy !== null)) continue;
        const inUse = versionInUse(live);
        const inUseContent =
          inUse === undefined ? undefined : readWorkflowContent(inUse.content);
        const sibling = workflows
          .filter(
            ({ first }) =>
              first.productKey === place.productKey &&
              first.capabilityKey === place.capabilityKey,
          )
          .flatMap(({ rows }) => rows)
          .map(({ content }) => readWorkflowContent(content).job)
          .find((job) => job !== null);
        const attempt = place.gettingStarted
          ? gettingStartedAttempt(gettingIn, place)
          : attempts.find(
              (each) =>
                each.productKey === place.productKey &&
                each.capabilityKey === place.capabilityKey &&
                each.surface === place.surface,
            );
        const newestWrittenFrom = live
          .map(({ content }) => readWorkflowContent(content).writtenFrom)
          .flatMap((from) =>
            from?.kind === 'attempt' ? [endedAt.get(from.attemptId)] : [],
          )
          .filter((at): at is Date => at !== undefined)
          .reduce<Date | null>(
            (newest, at) => (newest === null || at > newest ? at : newest),
            null,
          );
        const product = snapshot.products.find(
          ({ key }) => key === place.productKey,
        );
        const docsSteps =
          !place.gettingStarted &&
          product !== undefined &&
          draftableCapabilities(product).some(
            ({ key }) => key === place.capabilityKey,
          );
        const goal = inUse === undefined;
        const inUseView = goal
          ? {
              basis: 'goal_only' as const,
              stepCount: 0,
              newestAttemptEndedAt: null,
            }
          : {
              basis: inUse.basis,
              stepCount: inUseContent?.steps.length ?? 0,
              newestAttemptEndedAt: newestWrittenFrom,
            };
        const write = whatToWrite({
          attempt:
            attempt === undefined
              ? null
              : {
                  id: attempt.id,
                  result: attempt.result,
                  notMadeReason: attempt.notMadeReason,
                  endedAt: attempt.endedAt,
                },
          docsSteps,
          inUse: inUseView,
        });
        const evidenceAllowed =
          options.evidence ||
          (write.kind === 'archive_goal' && workflow !== undefined);
        pairs.set(key, {
          ...place,
          workflowId: workflow?.first.workflowId ?? null,
          // Getting started's job is its line's words, so a workflow moved
          // to another line is written in its new line's name.
          jobText: place.gettingStarted
            ? place.jobText
            : (inUseContent?.job?.text ?? place.jobText),
          outcome: inUseContent?.job?.outcome ?? sibling?.outcome ?? null,
          goal,
          write: evidenceAllowed ? write : { kind: 'nothing' },
          evidence: place.gettingStarted ? 'getting_in' : 'job',
          inUseProven: inUse?.basis === 'proven',
          docsFallback: docsSteps && inUseView.stepCount === 0,
          productStart: place.gettingStarted
            ? 'sign_up'
            : logins.has(place.surfaceEntity)
              ? 'test_account'
              : 'none',
        });
      }
      const planned = [...pairs.values()].filter(
        (pair) => pair.goal || pair.write.kind !== 'nothing',
      );
      const goals = new Map<string, GoalJob>();
      for (const pair of planned) {
        if (!pair.goal || pair.outcome !== null) continue;
        const key = `${pair.productKey}\n${pair.capabilityKey}`;
        if (goals.has(key)) continue;
        const product = snapshot.products.find(
          ({ key: productKey }) => productKey === pair.productKey,
        );
        if (product === undefined) continue;
        goals.set(key, goalJobOf(snapshot, product, pair));
      }
      return { pairs: planned, goals: [...goals.values()] };
    },

    async evidence(scope, versionId, pair) {
      if (pair.write.kind !== 'attempt')
        throw new InvariantViolationError(
          'Evidence was read for a pair not written from an attempt.',
        );
      const row = await findAttempt(database, scope, pair.write.attemptId);
      if (row === undefined)
        return {
          kind: 'none',
          reason: 'the attempt is not in its workspace',
          ours: true,
        };
      const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
      const reach = await reachOf(snapshot, pair, row, input.jobHosts);
      const agent = (row.report as { agent?: unknown } | null)?.agent;
      if (pair.evidence === 'getting_in') {
        const report = gettingInReportSchema.safeParse(agent);
        if (!report.success)
          return {
            kind: 'none',
            reason: 'the getting-in report is not readable',
            ours: true,
          };
        const record = await loadAttemptRecord(input.records, scope, row.id);
        const events = recordEvents(record, reach, pair.surface);
        return events.length === 0
          ? {
              kind: 'none',
              reason: `nothing on ${surfaceWords(pair.surface)}`,
              ours: false,
            }
          : {
              kind: 'evidence',
              mode: 'recording',
              events,
              report: reportLines(report.data.steps),
              record,
              attemptResult: 'done',
            };
      }
      const report = jobReportSchema.parse(agent);
      if (pair.write.mode === 'located') {
        const events = locatedEvents(reach, pair.surface, report.steps);
        return events.length === 0
          ? {
              kind: 'none',
              reason: 'no found step on the product and surface',
              ours: false,
            }
          : {
              kind: 'evidence',
              mode: 'located',
              events,
              report: [],
              record: null,
              attemptResult: 'located',
            };
      }
      const record = await loadAttemptRecord(input.records, scope, row.id);
      const events = recordEvents(record, reach, pair.surface);
      return events.length === 0
        ? {
            kind: 'none',
            reason: `nothing on ${surfaceWords(pair.surface)}`,
            ours: false,
          }
        : {
            kind: 'evidence',
            mode: 'recording',
            events,
            report: reportLines(report.steps),
            record,
            attemptResult: 'done',
          };
    },

    async store(scope, { versionId, model, pairs, goals, written }) {
      const starters = await listStarters(database);
      const at = now();
      return database.transaction().execute(async (tx) => {
        if (!(await shareLiveWorkspaceRow(tx, scope)))
          return { gating: [], notGated: [], archived: 0, workflows: {} };
        await lockWorkflowStore(tx, scope);
        const pairKey = pairKeyOf;
        const goalOf = new Map(
          goals.map((goal) => [
            `${goal.productKey}\n${goal.capabilityKey}`,
            goal,
          ]),
        );
        const known = await findPairWorkflows(tx, scope, pairs);
        // Read again under the lock: a person may have removed the job from
        // a surface (unticked, or moved a workflow off) while this run's
        // model calls were in flight, after its plan.
        const removed = await listRemovedSurfaces(tx, scope);
        // A pair that needs a workflow and has a goal (or an outcome to
        // copy) gets one; a job whose goal failed gets none this run.
        const toCreate = pairs.filter(
          (pair) =>
            !known.has(pairKey(pair)) &&
            !removed.has(
              `${pair.productKey}\n${pair.capabilityKey}\n${pair.surface}`,
            ) &&
            pair.write.kind !== 'archive_goal' &&
            (pair.outcome !== null ||
              goalOf.has(`${pair.productKey}\n${pair.capabilityKey}`)),
        );
        const created = await insertPairWorkflows(
          tx,
          scope,
          toCreate.map((pair) => ({
            productKey: pair.productKey,
            capabilityKey: pair.capabilityKey,
            surface: pair.surface,
            title:
              goalOf.get(`${pair.productKey}\n${pair.capabilityKey}`)?.title ??
              titleOf(pair.jobText),
          })),
        );
        const workflowOf = (pair: PlannedPair) =>
          known.get(pairKey(pair)) ?? created.get(pairKey(pair));
        const state = await readWritingState(tx, scope, [
          ...new Set(pairs.flatMap((pair) => workflowOf(pair) ?? [])),
        ]);
        const rows: WrittenVersionRow[] = [];
        const gating: string[] = [];
        const notGated: string[] = [];
        const nextVersion = new Map(state.newest);
        const take = (workflowId: string) => {
          const next = (nextVersion.get(workflowId) ?? 0) + 1;
          nextVersion.set(workflowId, next);
          return next;
        };
        for (const pair of pairs) {
          const workflowId = workflowOf(pair);
          if (workflowId === undefined) continue;
          const goal = goalOf.get(`${pair.productKey}\n${pair.capabilityKey}`);
          const outcome = pair.outcome ?? goal?.outcome;
          if (
            pair.goal &&
            outcome !== undefined &&
            !state.hasVersion.has(workflowId)
          ) {
            const starter =
              goal?.starter === null || goal?.starter === undefined
                ? undefined
                : starters.find(({ name }) => name === goal.starter);
            const id = crypto.randomUUID();
            rows.push({
              id,
              workflowId,
              version: take(workflowId),
              content: goalContent({ text: pair.jobText, outcome }),
              brandVaultVersionId: versionId,
              starterRepositoryId: starter?.id ?? null,
              starterRevision: starter?.ref ?? null,
              productStart: pair.productStart,
              status: 'not_gated',
              basis: 'goal_only',
              provenAttemptId: null,
              provenRunId: null,
              model,
            });
            notGated.push(id);
            // A version written from an attempt in this same store copies
            // the goal's starter, as every later version does.
            if (starter !== undefined) {
              const goalStarter = { id: starter.id, revision: starter.ref };
              state.starter.set(workflowId, goalStarter);
              state.attemptStarter.set(workflowId, goalStarter);
            }
          }
        }
        for (const each of written) {
          const pair = pairs.find((one) => pairKey(one) === pairKey(each));
          const workflowId = pair === undefined ? undefined : workflowOf(pair);
          if (pair === undefined || workflowId === undefined) continue;
          const from = each.content.writtenFrom;
          // A replayed step, or a second event for the same attempt, stores
          // nothing twice: the attempt a version was written from keys it.
          if (
            from?.kind === 'attempt' &&
            state.writtenFrom.has(`${workflowId}\n${from.attemptId}`)
          )
            continue;
          // An attempt uses no starter: its version keeps the goal's pick,
          // never a docs draft's (`attemptStarter`).
          const before = (
            from?.kind === 'attempt' ? state.attemptStarter : state.starter
          ).get(workflowId);
          const id = crypto.randomUUID();
          rows.push({
            id,
            workflowId,
            version: take(workflowId),
            content: each.content,
            brandVaultVersionId: versionId,
            starterRepositoryId: before?.id ?? null,
            starterRevision: before?.revision ?? null,
            productStart: pair.productStart,
            status: 'gating',
            basis: each.basis,
            provenAttemptId: each.provenAttemptId,
            provenRunId: null,
            model,
          });
          gating.push(id);
        }
        await insertWrittenVersions(tx, scope, rows, at);
        const archived = await archiveGeneratedGoals(
          tx,
          scope,
          pairs.flatMap((pair) => {
            const id = known.get(pairKey(pair));
            return pair.write.kind === 'archive_goal' && id !== undefined
              ? [id]
              : [];
          }),
          buildSoftDelete({ deletedBy: null, now: at }),
        );
        await auditWriter.appendMany(
          tx,
          archived.map((id) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'workflow.archived',
            resourceType: 'workflow',
            resourceId: id,
            metadata: { workspaceId: scope.workspaceId, notOfferedHere: true },
            correlationId: null,
          })),
        );
        const workflows = Object.fromEntries(
          pairs.flatMap((pair) => {
            const id = workflowOf(pair);
            return id === undefined || archived.includes(id)
              ? []
              : [[pairKey(pair), id] as const];
          }),
        );
        return { gating, notGated, archived: archived.length, workflows };
      });
    },

    async moveGettingStarted(scope, versionId) {
      if (!(await isLiveWorkspace(database, scope)))
        return { moved: 0, notGated: [], archived: 0 };
      const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
      const at = now();
      return database.transaction().execute(async (tx) => {
        if (!(await shareLiveWorkspaceRow(tx, scope)))
          return { moved: 0, notGated: [], archived: 0 };
        await lockWorkflowStore(tx, scope);
        const versions = await listPairVersions(tx, scope);
        const accountOrder = await listAccountOrder(tx, scope);
        const removed = await listRemovedSurfaces(tx, scope);
        const workflows = [
          ...Map.groupBy(versions, (row) => row.workflowId).values(),
        ].flatMap((rows) => {
          const [first] = rows;
          return first === undefined ? [] : [{ first, rows }];
        });
        const live = gettingStartedWorkflowsOf(workflows);
        const accounts = gettingStartedAccounts(snapshot, accountOrder, live);
        // Each account without a workflow at its own place takes the one
        // that is its by its key (`ownedGettingStarted`), unless a person
        // edited it or removed the job from the new place.
        const owned = ownedGettingStarted(accounts, live);
        const candidates = [...owned].filter(
          ([account, workflow]) =>
            !workflow.personEdited &&
            !removed.has(
              `${account.productKey}\n${account.capabilityKey}\n${account.surface}`,
            ),
        );
        // A place a workflow leaves in this same move is free; one a
        // staying workflow holds is not, so nothing lands beside it.
        const leaving = new Set(
          candidates.map(([, workflow]) => workflow.workflowId),
        );
        const moves = candidates
          .filter(
            ([account, workflow]) =>
              !live.some(
                (other) =>
                  other !== workflow &&
                  !leaving.has(other.workflowId) &&
                  other.productKey === account.productKey &&
                  other.capabilityKey === account.capabilityKey &&
                  other.surface === account.surface,
              ),
          )
          .map(([account, workflow]) => {
            const line = snapshot.products.find(
              ({ key }) => key === account.productKey,
            );
            // Its account was filed under a line of this snapshot.
            if (line === undefined)
              throw new InvariantViolationError(
                `getting started filed under line ${account.productKey}, which the snapshot does not hold`,
              );
            // Named for the line it now sits at: no person edited it.
            const jobText = gettingStartedJob(line);
            const old = snapshot.products.find(
              ({ key }) => key === workflow.productKey,
            );
            return {
              workflowId: workflow.workflowId,
              from: workflow.productKey,
              productKey: account.productKey,
              capabilityKey: account.capabilityKey,
              title: titleOf(jobText),
              jobText,
              // The old line's name; read from its job when the vault no
              // longer holds the line.
              oldName: old === undefined ? undefined : lineName(old),
              newName: lineName(line),
            };
          });
        const moved: typeof moves = [];
        for (const move of moves)
          // eslint-disable-next-line no-await-in-loop -- one transaction runs one query at a time; a workspace has one or two accounts
          if (await moveGeneratedWorkflow(tx, scope, move, at))
            moved.push(move);
        // Its next version in the new line's words: the judge never reads a
        // job or outcome naming the line it left, and the version in use
        // is never edited.
        const notGated: string[] = [];
        const statusFacts: { id: string; status: string }[] = [];
        // A move that keeps its line (only the key changed) words nothing.
        for (const move of moved.filter(
          ({ from, productKey }) => from !== productKey,
        )) {
          // eslint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
          const reworded = await insertRewordedVersion(
            tx,
            scope,
            {
              workflowId: move.workflowId,
              brandVaultVersionId: versionId,
              reword: (content) =>
                content.job === null
                  ? undefined
                  : rewordedFor(
                      content,
                      move.jobText,
                      namesToSwap(
                        snapshot.company.facts.name?.[0]?.value.text,
                        move.oldName ?? lineOfJob(content.job.text),
                        move.newName,
                      ),
                    ),
            },
            at,
          );
          if (reworded === undefined) continue;
          // In use at once: its asks are due now.
          if (reworded.status !== 'gating') notGated.push(reworded.id);
          statusFacts.push(
            ...reworded.superseded.map((id) => ({ id, status: 'superseded' })),
            ...(reworded.status === 'ready'
              ? [{ id: reworded.id, status: 'ready' }]
              : []),
          );
        }
        await auditWriter.appendMany(
          tx,
          moved.map((move) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'workflow.line_changed',
            resourceType: 'workflow',
            resourceId: move.workflowId,
            metadata: {
              workspaceId: scope.workspaceId,
              from: move.from,
              to: move.productKey,
            },
            correlationId: null,
          })),
        );
        await auditWriter.appendMany(
          tx,
          statusFacts.map(({ id, status }) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'workflow_version.status_changed',
            resourceType: 'workflow_version',
            resourceId: id,
            metadata: { workspaceId: scope.workspaceId, status },
            correlationId: null,
          })),
        );
        // A generated one no account owns, at no account's place, is for a
        // surface research no longer holds (JobBoard's getting started on
        // its docs page, once a sign-up surface): archived as a person's
        // archive does (#843), its asks with it. A person's stays.
        const placeOf = (each: {
          readonly productKey: string;
          readonly capabilityKey: string;
          readonly surface: string;
        }) => `${each.productKey}\n${each.capabilityKey}\n${each.surface}`;
        const held = new Set([
          ...accounts.map(placeOf),
          ...[...owned.values()].map(({ workflowId }) => workflowId),
        ]);
        const staleGettingStarted = live.filter(
          (workflow) =>
            !workflow.personEdited &&
            !held.has(placeOf(workflow)) &&
            !held.has(workflow.workflowId),
        );
        // A generated workflow from before workflows had a surface, whose
        // job now has a workflow on a surface: that one replaced it
        // (JobBoard's "Apply for a gig on JobBoard", its catch-all
        // `* jobboard.example/*` step beside the API and MCP workflows). A
        // workspace with none on a surface still runs on it, so it stays.
        const onSurface = new Set(
          workflows.flatMap(({ first }) =>
            !first.archived && first.surface !== null
              ? [`${first.productKey}\n${first.capabilityKey ?? ''}`]
              : [],
          ),
        );
        const replaced = workflows.flatMap((workflow) => {
          const { first } = workflow;
          return !first.archived &&
            first.surface === null &&
            first.capabilityKey !== null &&
            !personEdited(workflow) &&
            onSurface.has(`${first.productKey}\n${first.capabilityKey}`)
            ? [{ workflowId: first.workflowId, replaced: true }]
            : [];
        });
        const stale = [
          ...staleGettingStarted.map(({ workflowId }) => ({
            workflowId,
            replaced: false,
          })),
          ...replaced,
        ];
        const archiveFields = buildSoftDelete({ deletedBy: null, now: at });
        for (const workflow of stale)
          // eslint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
          await archiveManagedWorkflow(
            tx,
            scope,
            workflow.workflowId,
            archiveFields,
          );
        await auditWriter.appendMany(
          tx,
          stale.map((workflow) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'workflow.archived',
            resourceType: 'workflow',
            resourceId: workflow.workflowId,
            // Its surface is gone, or a workflow on a surface replaced it.
            metadata: workflow.replaced
              ? { workspaceId: scope.workspaceId, replacedOnSurface: true }
              : { workspaceId: scope.workspaceId, surfaceGone: true },
            correlationId: null,
          })),
        );
        return { moved: moved.length, notGated, archived: stale.length };
      });
    },

    async archiveJobsGone(scope, versionId) {
      if (!(await isLiveWorkspace(database, scope)))
        return { archived: 0, asksArchived: 0 };
      const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
      const at = now();
      return database.transaction().execute(async (tx) => {
        if (!(await shareLiveWorkspaceRow(tx, scope)))
          return { archived: 0, asksArchived: 0 };
        await lockWorkflowStore(tx, scope);
        // Read under the lock: a person may have edited one meanwhile.
        const gone = jobGoneWorkflows(
          snapshot,
          await listPairVersions(tx, scope),
        );
        const fields = buildSoftDelete({ deletedBy: null, now: at });
        const archived = await archiveGeneratedWorkflows(
          tx,
          scope,
          gone,
          fields,
        );
        // Its asks generation wrote and no person changed go with it, so
        // they stop running; a person's ask stays (as moving a
        // workflow to another surface does).
        const asks: string[] = [];
        for (const workflowId of archived)
          asks.push(
            // eslint-disable-next-line no-await-in-loop -- one transaction runs one query at a time
            ...(await deleteWorkflowScenarios(tx, scope, workflowId, fields, {
              onlyUntouchedGenerated: true,
            })),
          );
        await auditWriter.appendMany(tx, [
          ...archived.map((id) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'workflow.archived',
            resourceType: 'workflow',
            resourceId: id,
            metadata: { workspaceId: scope.workspaceId, jobGone: true },
            correlationId: null,
          })),
          ...asks.map((id) => ({
            orgId: scope.orgId,
            attribution: GENERATION_ATTRIBUTION,
            action: 'scenario.deleted',
            resourceType: 'scenario',
            resourceId: id,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          })),
        ]);
        return { archived: archived.length, asksArchived: asks.length };
      });
    },

    async runPlan(scope, ids) {
      const source = await findRunWritingSource(database, scope, ids);
      return runPairOf(source);
    },

    async runEvidence(scope, versionId, pair, runId) {
      const [snapshot, record] = await Promise.all([
        snapshots.readVaultSnapshot(scope, versionId),
        loadRecord(input.records, scope, runId),
      ]);
      const events = recordEvents(
        record,
        vaultReach(snapshot, pair.productKey),
        pair.surface,
      );
      return events.length === 0
        ? {
            kind: 'none',
            reason: `nothing on ${surfaceWords(pair.surface)}`,
            ours: false,
          }
        : { kind: 'evidence', events, record };
    },

    async storeFromRun(scope, { versionId, model, pair, runId, content }) {
      const at = now();
      return database.transaction().execute(async (tx) => {
        if (!(await shareLiveWorkspaceRow(tx, scope)))
          return { kind: 'nothing' as const, reason: 'the workspace is gone' };
        await lockWorkflowStore(tx, scope);
        // Read again under the lock: the version in use may have changed
        // (proven meanwhile, edited by a person) while the writer was asked.
        const current = runPairOf(
          await findRunWritingSource(tx, scope, {
            workflowId: pair.workflowId,
            runId,
          }),
        );
        if (current.kind === 'nothing') return current;
        if (current.pair.versionInUseId !== pair.versionInUseId)
          return {
            kind: 'nothing' as const,
            reason: 'the version in use changed while the writer was asked',
          };
        const state = await readWritingState(tx, scope, [pair.workflowId]);
        // A replayed step, or a second event for the same run, stores nothing twice.
        if (state.writtenFrom.has(`${pair.workflowId}\n${runId}`))
          return {
            kind: 'nothing' as const,
            reason: 'a version was already written from this run',
          };
        const starter = state.starter.get(pair.workflowId);
        const id = crypto.randomUUID();
        await insertWrittenVersions(
          tx,
          scope,
          [
            {
              id,
              workflowId: pair.workflowId,
              version: (state.newest.get(pair.workflowId) ?? 0) + 1,
              content,
              brandVaultVersionId: versionId,
              starterRepositoryId: starter?.id ?? null,
              starterRevision: starter?.revision ?? null,
              productStart: pair.productStart,
              status: 'gating',
              basis: 'proven',
              provenAttemptId: null,
              provenRunId: runId,
              model,
            },
          ],
          at,
        );
        return { kind: 'stored' as const, versionId: id };
      });
    },
  };
}

/**
 * Whether moving up writes for this workflow from this run: a live,
 * generated workflow on a surface whose version in use is the run's own, is
 * not proven, and has the job's outcome. A person's version stays in use
 * until a person edits again, so nothing is written beside it.
 */
function runPairOf(
  source: Awaited<ReturnType<typeof findRunWritingSource>>,
):
  | { readonly kind: 'write'; readonly pair: RunPair }
  | { readonly kind: 'nothing'; readonly reason: string } {
  const nothing = (reason: string) => ({ kind: 'nothing' as const, reason });
  if (source === undefined) return nothing('the workflow or the run is gone');
  const { workflow } = source;
  if (workflow.archived) return nothing('the workflow is archived');
  if (workflow.capabilityKey === null || workflow.surface === null)
    return nothing('the workflow names no job on a surface');
  if (source.versions.some(({ createdBy }) => createdBy !== null))
    return nothing("a person's version is in use");
  const inUse = versionInUse(source.versions);
  if (inUse === undefined) return nothing('the workflow has no version in use');
  if (inUse.id !== source.runVersionId)
    return nothing("the run's version is no longer the one in use");
  if (inUse.basis === 'proven') return nothing('the version in use is proven');
  const job = readWorkflowContent(inUse.content).job;
  if (job === null) return nothing('the version in use has no outcome');
  return {
    kind: 'write',
    pair: {
      workflowId: workflow.id,
      productKey: workflow.productKey,
      capabilityKey: workflow.capabilityKey,
      surface: workflow.surface,
      jobText: job.text,
      outcome: job.outcome,
      versionInUseId: inUse.id,
      productStart: inUse.productStart,
    },
  };
}

/**
 * Where the product is for a run: its product's and its company's hosts,
 * MCP server names and binaries in the vault, as judging reads a run's
 * steps. A run has no attempt kind to name its hosts. Its hosts are the
 * record's by the attempt's own rule (`recordedHosts`): a product under a
 * path on a host it shares is only that path, so a run of a product at
 * github.com/acme/tool never takes another github.com page as its answer.
 */
export function vaultReach(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): ProductReach {
  const product = snapshot.products.find(({ key }) => key === productKey);
  const surfaces = [...(product?.surfaces ?? []), ...snapshot.company.surfaces];
  return {
    hosts: recordedHosts(snapshot, productKey),
    ...namesIn(surfaces),
  };
}

/**
 * The product's MCP servers, as the agent's configuration names them
 * (`mcpServerName`) so its calls match, and its binaries: one rule for an
 * attempt's reach and a run's.
 */
function namesIn(
  surfaces: readonly SnapshotSurface[],
): Pick<ProductReach, 'mcpServers' | 'binaries'> {
  return {
    mcpServers: surfaces
      .filter(({ kind }) => kind === 'mcp_server')
      .map(mcpServerName),
    binaries: surfaces.flatMap((surface) =>
      (surface.facts.binary ?? []).map(({ value }) => value.name),
    ),
  };
}

interface Place {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  /** The pair's surface entity, `<kind>:<key>`, whose login runs use. */
  readonly surfaceEntity: string;
  readonly gettingStarted: boolean;
  /** The job's words from the record, or getting started's own. */
  readonly jobText: string;
}

/** A mix slot's job on its surface; asks with no workflow have none. */
function placeOf(
  slot: MixSlot,
  snapshot: BrandVaultSnapshot,
  /** Each account's getting-started job key, by `<line>\n<account>`. */
  gettingStartedKey: ReadonlyMap<string, string>,
): Place | undefined {
  const product = snapshot.products.find(({ key }) => key === slot.productKey);
  if (product === undefined) return undefined;
  switch (slot.kind) {
    case 'getting_started':
      return {
        productKey: slot.productKey,
        capabilityKey:
          gettingStartedKey.get(`${slot.productKey}\n${slot.accountKey}`) ??
          gettingStartedKeyOf(
            slot.productKey,
            slot.accountKey,
            slot.accountKey,
          ),
        surface: slot.surface,
        surfaceEntity: `${slot.surface}:${slot.accountKey}`,
        gettingStarted: true,
        jobText: gettingStartedJob(product),
      };
    case 'workflow':
    case 'person_workflow': {
      if (slot.capabilityKey === null || slot.surface === null)
        return undefined;
      const capability = product.capabilities.find(
        ({ key }) => key === slot.capabilityKey,
      );
      const surface = surfaceOf(snapshot, product, slot.surface);
      return {
        productKey: slot.productKey,
        capabilityKey: slot.capabilityKey,
        surface: slot.surface,
        surfaceEntity: `${slot.surface}:${surface?.key ?? ''}`,
        gettingStarted: false,
        jobText: capability?.facts.job?.[0]?.value.text ?? slot.capabilityKey,
      };
    }
    case 'standalone':
    case 'head_to_head':
      return undefined;
  }
}

function surfaceOf(
  snapshot: BrandVaultSnapshot,
  product: SnapshotProduct,
  kind: SimulationSurface,
): SnapshotSurface | undefined {
  return (
    product.surfaces.find((surface) => surface.kind === kind) ??
    snapshot.company.surfaces.find((surface) => surface.kind === kind)
  );
}

/** The newest getting-in attempt that made this account's login, else the newest of its kind and line. */
function gettingStartedAttempt(
  attempts: Awaited<ReturnType<typeof gettingInAttempts>>,
  place: Place,
) {
  const result = (row: (typeof attempts)[number]) => ({
    id: row.id,
    result: row.result,
    notMadeReason: null,
    endedAt: row.endedAt,
  });
  const linked = attempts.find(
    ({ account }) => account === place.surfaceEntity,
  );
  if (linked !== undefined) return result(linked);
  // An attempt that signed in with a login it already had shows no one
  // getting started (JobBoard's round 3 signed in at /api/members/login,
  // and the writer rightly chose no step from it).
  const ofKind = attempts.find(
    ({ surface, productKey, signedIn }) =>
      !signedIn &&
      surface === place.surface &&
      (productKey === null || productKey === place.productKey),
  );
  return ofKind === undefined ? undefined : result(ofKind);
}

function goalJobOf(
  snapshot: BrandVaultSnapshot,
  product: SnapshotProduct,
  pair: PlannedPair,
): GoalJob {
  const company = snapshot.company.facts.name?.[0]?.value.text;
  const line = goalLine(product);
  const capability = product.capabilities.find(
    ({ key }) => key === pair.capabilityKey,
  );
  const served = capability?.facts.serves?.[0]?.entity?.key;
  const situation = product.situations.find(({ key }) => key === served);
  const wants = situation?.facts.situation?.[0]?.value.wants;
  const needsFirst = capability?.facts.needs_first?.[0]?.value.text;
  return {
    productKey: pair.productKey,
    capabilityKey: pair.capabilityKey,
    job: pair.jobText,
    ...(company === undefined ? {} : { company }),
    line,
    ...(wants === undefined ? {} : { wants }),
    ...(needsFirst === undefined ? {} : { needsFirst }),
    gettingStarted: pair.gettingStarted,
  };
}

/**
 * Where the product is for this pair: a job attempt's hosts are its kind's
 * own (`productHostsOf`); getting started's are the pages its report
 * signed up and in on, never every host. MCP servers and binaries come
 * from the record as runs read it.
 */
async function reachOf(
  snapshot: BrandVaultSnapshot,
  pair: PlannedPair,
  row: NonNullable<Awaited<ReturnType<typeof findAttempt>>>,
  jobHosts: (
    row: NonNullable<Awaited<ReturnType<typeof findAttempt>>>,
  ) => Promise<readonly string[]>,
): Promise<ProductReach> {
  const product = snapshot.products.find(({ key }) => key === pair.productKey);
  const surfaces = [...(product?.surfaces ?? []), ...snapshot.company.surfaces];
  const { mcpServers, binaries } = namesIn(surfaces);
  if (pair.evidence === 'job')
    return { hosts: await jobHosts(row), mcpServers, binaries };
  const report = gettingInReportSchema.safeParse(
    (row.report as { agent?: unknown } | null)?.agent,
  );
  const urls = report.success
    ? [report.data.signUpUrl, report.data.signInUrl, report.data.signedIn?.url]
    : [];
  const hosts = urls.flatMap((url) =>
    url !== null && url !== undefined && URL.canParse(url)
      ? (hostOf(url) ?? [])
      : [],
  );
  return { hosts: [...new Set(hosts)], mcpServers, binaries };
}

/** A line's name as the Brand Vault spells it. */
function lineName(product: SnapshotProduct): string {
  return product.facts.name?.[0]?.value.text ?? product.key;
}

/** A getting-started workflow's job, in its line's own name. */
function gettingStartedJob(product: SnapshotProduct): string {
  return `get started with ${lineName(product)}`;
}

/**
 * The line a getting-started job names: every one is written as
 * `get started with <line name>` (`gettingStartedJob`).
 */
export function lineOfJob(jobText: string): string | undefined {
  const prefix = 'get started with ';
  return jobText.startsWith(prefix) ? jobText.slice(prefix.length) : undefined;
}

/**
 * The old line's name to swap for the new one's in a moved getting
 * started's prose; none when it is not known or is the company's own name
 * (an outcome naming the company stays true on any line: "A Mailer account
 * exists").
 */
export function namesToSwap(
  company: string | undefined,
  from: string | undefined,
  to: string,
): { readonly from: string; readonly to: string } | undefined {
  return from === undefined || from.toLowerCase() === company?.toLowerCase()
    ? undefined
    : { from, to };
}

/**
 * A moved getting started's content in its new line's words: the job, and
 * the outcome and result titles with the old line's name swapped as a
 * whole word (the goal writer spells names letter for letter, as the Brand
 * Vault does).
 */
export function rewordedFor(
  content: WorkflowContent,
  jobText: string,
  names: { readonly from: string; readonly to: string } | undefined,
): WorkflowContent {
  // Whole words only: "Mail" moving to "Automations" never touches "Email".
  const word =
    names === undefined
      ? undefined
      : new RegExp(
          `(?<![\\p{L}\\p{N}])${RegExp.escape(names.from)}(?![\\p{L}\\p{N}])`,
          'gu',
        );
  const swap = (text: string) =>
    word === undefined || names === undefined
      ? text
      : text.replace(word, names.to);
  return {
    ...content,
    job:
      content.job === null
        ? null
        : { text: jobText, outcome: swap(content.job.outcome) },
    results: content.results.map((result) => ({
      ...result,
      title: swap(result.title),
    })),
  };
}

/** A workflow's title from a job's words when no goal named it: "Apply to a gig". */
function titleOf(jobText: string): string {
  return jobText.charAt(0).toUpperCase() + jobText.slice(1);
}

/** A person added or moved the workflow, or wrote one of its versions. */
function personEdited(workflow: {
  readonly first: PairVersionRow;
  readonly rows: readonly PairVersionRow[];
}): boolean {
  return (
    workflow.first.byPerson ||
    workflow.rows.some(({ createdBy }) => createdBy !== null)
  );
}

/**
 * The generated workflows whose job is no longer on their surface in this
 * snapshot (`jobPlaces`): the job left its line's record (a full research
 * run no longer lists it), or its `done_on` no longer names the surface.
 * A workflow a person added, moved or wrote a version of stays, as does
 * getting started (its own rule, in `moveGettingStarted`) and one from
 * before workflows had a surface (the replaced rule there).
 */
export function jobGoneWorkflows(
  snapshot: BrandVaultSnapshot,
  versions: readonly PairVersionRow[],
): string[] {
  const places = jobPlaces(snapshot);
  return [...Map.groupBy(versions, (row) => row.workflowId).values()].flatMap(
    (rows) => {
      const [first] = rows;
      if (first === undefined) return [];
      const { workflowId, productKey, capabilityKey, surface, archived } =
        first;
      return !archived &&
        capabilityKey !== null &&
        surface !== null &&
        !isGettingStartedKey(capabilityKey) &&
        !personEdited({ first, rows }) &&
        !places.has(removedKeyOf(productKey, capabilityKey, surface))
        ? [workflowId]
        : [];
    },
  );
}

/** The live getting-started workflows, each with whether a person edited it. */
function gettingStartedWorkflowsOf(
  workflows: readonly {
    readonly first: PairVersionRow;
    readonly rows: readonly PairVersionRow[];
  }[],
): (GettingStartedWorkflow & { readonly workflowId: string })[] {
  return workflows.flatMap((workflow) => {
    const { workflowId, productKey, capabilityKey, surface, archived } =
      workflow.first;
    return !archived &&
      capabilityKey !== null &&
      surface !== null &&
      isGettingStartedKey(capabilityKey)
      ? [
          {
            workflowId,
            productKey,
            capabilityKey,
            surface,
            personEdited: personEdited(workflow),
          },
        ]
      : [];
  });
}
