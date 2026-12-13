import {
  simulationTestPlanSchema,
  simulationTestResultSchema,
  simulationTestRulesSchema,
  type SimulationKeyPlacement,
  type SimulationProxyRule,
  type SimulationTestPlan,
  type SimulationTestResult,
  type SimulationTestSide,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import type {
  AuditAttribution,
  BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { servedEditOf, workOutTestResult } from '../../domain/test-result.js';
import { ConflictError, InvariantViolationError } from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { listPreparedStarters } from '../repositories/repository-lookup-repository.js';
import { starterForLanguages } from '../simulations/prompt-schedule-policy.js';
import {
  keyPlacementOf,
  productLanguages,
} from '../simulations/scenario-vault.js';
import {
  agentFingerprint,
  setupFingerprint,
} from '../simulations/fingerprints.js';
import { launchRuns } from '../simulations/run-launch.js';
import { listHeldKeySurfaces } from '../simulations/held-keys-repository.js';
import type { SimulationTestEnded } from './events.js';
import {
  cancelQueuedRuns,
  findAskPairs,
  findAsks,
  findQueuedTestRuns,
  findRunsPerSide,
  findTestForResult,
  lockTestResult,
  findTestRuns,
  insertTest,
  lockTest,
  reopenTest,
  writeResult,
  type TestOwner,
  type WorkspaceScope,
} from './repository.js';

/**
 * The shared test engine: fresh A and B runs of the same asks on every pair at the same
 * time, B differing only by the proxy rules it applies, and the result worked
 * out from their judgments. No routes of its own: the recommendations module
 * and PR checks call it.
 */

/** What a cancelled run's ending says. */
const CANCELLED_CAUSE =
  'Not started: its test was cancelled because its PR check was superseded or its pull request closed.';

/** The runs changed between counting a result and saving it. */
const CHANGED = Symbol('changed');

/** What one ask's runs start from and run on, read the way the schedule reads it. */
interface AskLaunch {
  readonly start:
    | { readonly workflowVersionId: string }
    | { readonly starterRepositoryId: string };
  readonly keyPlacement: SimulationKeyPlacement | null;
  /** Every pair the ask's scenario runs on. */
  readonly pairs: readonly string[];
}

/**
 * What a test's runs take from the workspace, read before the transaction
 * that launches them: the current vault version, per ask what it starts from
 * and its pairs, and the workspace's runs per side. A test run stamps the
 * workspace's current version, as a scheduled run does.
 */
export interface PreparedLaunch {
  readonly scope: WorkspaceScope;
  readonly vaultVersionId: string;
  readonly asks: ReadonlyMap<string, AskLaunch>;
  readonly runsPerSide: number;
}

export interface StartedTest {
  readonly testId: string;
  readonly runs: number;
}

export interface SimulationTestsService {
  /** Reads what the asks' runs start from; outside every transaction. */
  prepare(
    scope: WorkspaceScope,
    asks: readonly string[],
  ): Promise<PreparedLaunch>;
  /** Inserts the test and launches its runs in the caller's transaction. */
  startTest(
    transaction: DatabaseExecutor,
    launch: PreparedLaunch,
    input: {
      readonly owner: TestOwner;
      /** The pairs that had the problem; none for a PR check. */
      readonly problemPairs: readonly string[];
      /** Side B's rules; null for a Recheck: side A only. */
      readonly rules: readonly SimulationProxyRule[] | null;
      /**
       * Side A's own rules, for a base build that differs from live; null: side A marks `rules`.
       */
      readonly sideARules: readonly SimulationProxyRule[] | null;
      /**
       * Runs per side when the caller sets them: a PR check entry's `runs`,
       * whatever the workspace's samples setting.
       * Absent: the workspace's.
       */
      readonly runsPerSide?: number;
      /**
       * The pairs to run, of those the asks' scenarios run on: a PR check
       * entry's one agent model. Absent: every pair.
       */
      readonly pairs?: readonly string[];
      /**
       * The sides to queue now: a PR check queues side B first and adds side
       * A only after a failure. Absent: both for a test with
       * rules, side A for a Recheck.
       */
      readonly sides?: readonly SimulationTestSide[];
      readonly attribution: AuditAttribution;
      readonly now: Date;
    },
  ): Promise<StartedTest>;
  /**
   * Launches `runsPerSide` more on each side of every pair and reopens the
   * test; the result is worked out again over all its runs.
   */
  addRuns(
    transaction: DatabaseExecutor,
    launch: PreparedLaunch,
    input: {
      readonly testId: string;
      /** The sides to add: a PR check adds side A. Absent: as at start. */
      readonly sides?: readonly SimulationTestSide[];
      readonly attribution: AuditAttribution;
      readonly now: Date;
    },
  ): Promise<StartedTest>;
  /**
   * Writes the result so far and ends the test once every run settled. The
   * event to send when this call ended it; null otherwise.
   */
  workOutResult(
    scope: WorkspaceScope & { readonly testId: string },
  ): Promise<SimulationTestEnded | null>;
  /** Runs one start (or Add more runs) would launch for these asks. */
  plannedRuns(
    scope: WorkspaceScope,
    asks: readonly string[],
    twoSided: boolean,
    /** For Add more runs: the test's own pairs and runs per side. */
    plan?: SimulationTestPlan,
  ): Promise<number>;
  /**
   * Ends the test's runs still queued `cancelled`; runs
   * already running finish. The ids it cancelled: the caller sends one of
   * them as settled, so the result is worked out on what finished.
   */
  cancelTest(
    scope: WorkspaceScope & { readonly testId: string },
  ): Promise<readonly string[]>;
  /** Writes a Recheck's verdict into its ended test's result. */
  recordRecheck(
    transaction: DatabaseExecutor,
    scope: WorkspaceScope & { readonly testId: string },
    recheck: NonNullable<SimulationTestResult['recheck']>,
  ): Promise<void>;
}

export interface SimulationTestsDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  readonly audit: BulkAuditWriter;
  readonly timeBudgetSeconds: number;
  readonly now?: () => Date;
}

/** An ask whose runs cannot start now; the test is not started. */
function notLaunchable(reason: string): ConflictError {
  return new ConflictError(`This test cannot start: ${reason}.`);
}

/**
 * The launch order: per ask and pair, A then B, `runsPerSide` times. Rows
 * are written in one transaction in this order, and the claim hands a
 * workspace's runs out by `created_at`, so the two sides of a pair run in the
 * same minutes on the same pool.
 */
export function launchOrder(
  asks: ReadonlyMap<string, AskLaunch>,
  runsPerSide: number,
  sides: readonly SimulationTestSide[],
): {
  readonly scenarioVersionId: string;
  readonly agentModelId: string;
  readonly side: SimulationTestSide;
}[] {
  return [...asks].flatMap(([scenarioVersionId, ask]) =>
    ask.pairs.flatMap((agentModelId) =>
      Array.from({ length: runsPerSide }, () =>
        sides.map((side) => ({ scenarioVersionId, agentModelId, side })),
      ).flat(),
    ),
  );
}

/** Both sides for a test with rules; side A alone for a Recheck. */
function sidesOf(twoSided: boolean): SimulationTestSide[] {
  return twoSided ? ['a', 'b'] : ['a'];
}

/** A prepared launch narrowed to a test's own pairs and runs per side. */
function planned(
  prepared: PreparedLaunch,
  plan: SimulationTestPlan,
): PreparedLaunch {
  return {
    ...prepared,
    runsPerSide: plan.runsPerSide,
    asks: new Map(
      [...prepared.asks].map(([id, ask]) => [
        id,
        {
          ...ask,
          pairs: ask.pairs.filter((pair) => plan.pairs.includes(pair)),
        },
      ]),
    ),
  };
}

export function createSimulationTestsService(
  deps: SimulationTestsDependencies,
): SimulationTestsService {
  const now = deps.now ?? (() => new Date());

  async function launch(
    transaction: DatabaseExecutor,
    prepared: PreparedLaunch,
    test: {
      readonly id: string;
      readonly sides: readonly SimulationTestSide[];
      readonly attribution: AuditAttribution;
      readonly now: Date;
    },
  ): Promise<number> {
    const runs = launchOrder(prepared.asks, prepared.runsPerSide, test.sides);
    await launchRuns(
      transaction,
      deps.audit,
      runs.map((run) => {
        const ask = prepared.asks.get(run.scenarioVersionId);
        if (ask === undefined)
          throw new InvariantViolationError(
            `Launching test ${test.id} failed: ask ${run.scenarioVersionId} was not prepared`,
          );
        return {
          ...prepared.scope,
          agentModelId: run.agentModelId,
          runKind: 'scenario' as const,
          ...ask.start,
          scenarioVersionId: run.scenarioVersionId,
          brandVaultVersionId: prepared.vaultVersionId,
          // As every scheduled run: the agent finds the MCP server itself.
          mcpSetting: 'found' as const,
          keyPlacement: ask.keyPlacement,
          timeBudgetSeconds: deps.timeBudgetSeconds,
          test: { id: test.id, side: run.side },
          attribution: test.attribution,
          now: test.now,
        };
      }),
    );
    return runs.length;
  }

  return {
    async prepare(scope, asks) {
      const versionId = await deps.snapshots.currentVersionId(scope);
      if (versionId === undefined)
        throw notLaunchable('the workspace has no Brand Vault version yet');
      const snapshot = await deps.snapshots.readVaultSnapshot(scope, versionId);
      const [rows, prepared, runsPerSide, heldKeys] = await Promise.all([
        findAsks(deps.database, scope, asks),
        listPreparedStarters(deps.database),
        findRunsPerSide(deps.database, scope),
        listHeldKeySurfaces(deps.database, scope),
      ]);
      const pairs = await findAskPairs(
        deps.database,
        scope,
        rows.map((row) => row.scenario_id),
      );
      const launches = new Map<string, AskLaunch>();
      for (const id of asks) {
        const row = rows.find((one) => one.scenario_version_id === id);
        if (row === undefined)
          throw new InvariantViolationError(
            `Preparing a test failed: scenario version ${id} is not in workspace ${scope.workspaceId}`,
          );
        const askPairs = pairs
          .filter((one) => one.scenario_id === row.scenario_id)
          .map((one) => one.agent_model_id);
        if (askPairs.length === 0)
          throw notLaunchable('a scenario runs on no agent');
        if (row.workflow_version_id !== null) {
          const placement = keyPlacementOf(snapshot, row.product_key, heldKeys);
          if (placement === undefined)
            throw notLaunchable(
              "the Brand Vault's current version holds no product a workflow names",
            );
          launches.set(id, {
            start: { workflowVersionId: row.workflow_version_id },
            keyPlacement: placement,
            pairs: askPairs,
          });
        } else if (row.workflow_id !== null) {
          throw notLaunchable("a scenario's workflow has no version to run");
        } else {
          const starter = starterForLanguages(
            prepared,
            productLanguages(snapshot, row.product_key),
          );
          if (starter === undefined)
            throw notLaunchable(
              "no starter for the product's languages is prepared",
            );
          launches.set(id, {
            start: { starterRepositoryId: starter.id },
            keyPlacement: null,
            pairs: askPairs,
          });
        }
      }
      return { scope, vaultVersionId: versionId, asks: launches, runsPerSide };
    },

    async startTest(transaction, preparedLaunch, input) {
      const chosen = input.pairs;
      const prepared: PreparedLaunch = {
        ...preparedLaunch,
        runsPerSide: input.runsPerSide ?? preparedLaunch.runsPerSide,
        asks:
          chosen === undefined
            ? preparedLaunch.asks
            : new Map(
                [...preparedLaunch.asks].map(([id, ask]) => [
                  id,
                  {
                    ...ask,
                    pairs: ask.pairs.filter((pair) => chosen.includes(pair)),
                  },
                ]),
              ),
      };
      const pairs = [
        ...new Set([...prepared.asks.values()].flatMap((ask) => ask.pairs)),
      ];
      const plan = simulationTestPlanSchema.parse({
        asks: [...prepared.asks.keys()],
        pairs,
        problemPairs: input.problemPairs.filter((pair) => pairs.includes(pair)),
        runsPerSide: prepared.runsPerSide,
      });
      const { id } = await insertTest(transaction, {
        ...prepared.scope,
        owner: input.owner,
        plan,
        rules: input.rules,
        sideARules: input.sideARules,
        now: input.now,
      });
      const runs = await launch(transaction, prepared, {
        id,
        sides: input.sides ?? sidesOf(input.rules !== null),
        attribution: input.attribution,
        now: input.now,
      });
      return { testId: id, runs };
    },

    async addRuns(transaction, prepared, input) {
      const scope = { ...prepared.scope, testId: input.testId };
      // Reopened first: the row lock holds back a result being written from
      // a read that has not seen these runs.
      const test = await reopenTest(transaction, scope);
      if (test === undefined)
        throw new InvariantViolationError(
          `Adding runs failed: test ${input.testId} is not in workspace ${scope.workspaceId}`,
        );
      // The same pairs and runs per side as the test started with, so every
      // added run is in the result: an agent added to a scenario
      // since is not part of this test.
      const plan = simulationTestPlanSchema.parse(test.plan);
      const runs = await launch(transaction, planned(prepared, plan), {
        id: input.testId,
        sides: input.sides ?? sidesOf(test.rules !== null),
        attribution: input.attribution,
        now: input.now,
      });
      return { testId: input.testId, runs };
    },

    async workOutResult(scope) {
      // The counting runs outside any transaction: with many runs a side the
      // exact rank test takes seconds (performance.md: no long computation
      // inside a transaction). The write then saves it only if the test's
      // runs are still what it counted. If they changed in between (a
      // judgment, a settled run, a late usage report that sends no event of
      // its own), it counts again from the runs as they are now.
      const read = async (executor: DatabaseExecutor) => {
        const test = await findTestForResult(executor, scope);
        if (test === undefined)
          throw new InvariantViolationError(
            `Working out a result failed: test ${scope.testId} is not in workspace ${scope.workspaceId}`,
          );
        const rulesB =
          test.rules === null
            ? []
            : simulationTestRulesSchema.parse(test.rules);
        const rulesA =
          test.side_a_rules === null
            ? rulesB
            : simulationTestRulesSchema.parse(test.side_a_rules);
        const runs = (await findTestRuns(executor, scope)).map((run) => ({
          id: run.id,
          agentModelId: run.agent_model_id,
          scenarioVersionId: run.scenario_version_id,
          side: run.test_side,
          state: run.state,
          ending: run.ending,
          judging: run.judging,
          servedEdit: servedEditOf(
            run.test_side === 'a' ? rulesA : rulesB,
            run.served_edits,
          ),
          done: run.done,
          steps: run.steps,
          tokens: run.tokens === null ? null : Number(run.tokens),
        }));
        return { test, runs, inputs: JSON.stringify(runs) };
      };
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- counts again only when the runs changed
        const saved = await countAndSave(await read(deps.database));
        if (saved !== CHANGED) return saved;
      }

      async function countAndSave(counted: Awaited<ReturnType<typeof read>>) {
        const twoSided = counted.test.rules !== null;
        const { result, settled } = workOutTestResult({
          plan: simulationTestPlanSchema.parse(counted.test.plan),
          twoSided,
          countsBySide: counted.test.pr_check_id !== null,
          runs: counted.runs,
        });
        return deps.database.transaction().execute(async (transaction) => {
          const test = await lockTest(transaction, scope);
          if (test === undefined)
            throw new InvariantViolationError(
              `Working out a result failed: test ${scope.testId} left workspace ${scope.workspaceId}`,
            );
          const current = await read(transaction);
          if (current.inputs !== counted.inputs) return CHANGED;
          // A Recheck's verdict is its owner's, written once it ended; a later
          // judgment of one of its runs keeps it.
          const kept = simulationTestResultSchema
            .nullable()
            .parse(test.result)?.recheck;
          await writeResult(transaction, scope, {
            result: kept === undefined ? result : { ...result, recheck: kept },
            endedAt: settled ? (test.ended_at ?? now()) : null,
          });
          if (!settled || test.ended_at !== null) return null;
          return {
            schemaVersion: 1 as const,
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            testId: scope.testId,
            recommendationId: test.recommendation_id,
            prCheckId: test.pr_check_id,
            twoSided,
          };
        });
      }
    },

    async plannedRuns(scope, asks, twoSided, plan) {
      if (asks.length === 0) return 0;
      const rows = await findAsks(deps.database, scope, asks);
      const [pairs, runsPerSide] = await Promise.all([
        findAskPairs(
          deps.database,
          scope,
          rows.map((row) => row.scenario_id),
        ),
        findRunsPerSide(deps.database, scope),
      ]);
      const perAsk = rows.reduce(
        (sum, row) =>
          sum +
          pairs.filter(
            (one) =>
              one.scenario_id === row.scenario_id &&
              (plan === undefined || plan.pairs.includes(one.agent_model_id)),
          ).length,
        0,
      );
      return perAsk * (plan?.runsPerSide ?? runsPerSide) * (twoSided ? 2 : 1);
    },

    async cancelTest(scope) {
      return deps.database.transaction().execute(async (transaction) => {
        const queued = await findQueuedTestRuns(transaction, scope);
        return cancelQueuedRuns(transaction, {
          ...scope,
          cause: CANCELLED_CAUSE,
          now: now(),
          // Nothing ran: no cpus, memory, harness version or served model
          // was ever reported for these runs.
          runs: queued.map((run) => ({
            id: run.id,
            setupFingerprint: setupFingerprint({
              start: run.product_start,
              keyPlacement: run.key_placement,
              mcpSetting: run.mcp_setting,
              browserSetup: run.browser_setup,
              repository: run.repository_url,
              commit: run.repository_commit,
              agentImageDigest: run.agent_image_digest,
              cpus: null,
              memoryBytes: null,
              environmentImageDigest: run.prepared_image_digest,
              // Never claimed: no attempt started at all.
              startedSignedIn: false,
            }),
            agentFingerprint: agentFingerprint(
              {
                agent: run.agent_name,
                imageDigest: run.agent_image_digest,
                modelRequested: run.model,
                harnessVersion: null,
              },
              [],
            ),
          })),
        });
      });
    },

    async recordRecheck(transaction, scope, recheck) {
      const test = await lockTestResult(transaction, scope);
      const result = simulationTestResultSchema.nullable().parse(test?.result);
      if (test === undefined || result === null)
        throw new InvariantViolationError(
          `Recording a Recheck failed: test ${scope.testId} has no result in workspace ${scope.workspaceId}`,
        );
      await writeResult(transaction, scope, {
        result: { ...result, recheck },
        endedAt: test.ended_at,
      });
    },
  };
}
