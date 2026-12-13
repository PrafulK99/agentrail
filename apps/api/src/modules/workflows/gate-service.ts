import type { WakeRunner } from '../simulations/work-events.js';
import {
  readWorkflowContent,
  type BrandVaultSnapshot,
  type SimulationOutcome,
  type WorkflowAttentionReason,
  type WorkflowVersionStatus,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import {
  loadAttemptRecord,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import {
  evaluateWorkflow,
  loadRecord,
} from '../simulation-judging/workflow-evaluation.js';
import { listHeldKeySurfaces } from '../simulations/held-keys-repository.js';
import { keyPlacementOf } from '../simulations/scenario-vault.js';
import { DO_NOTHING_AGENT } from '../simulations/catalogue-service.js';
import { launchRun } from '../simulations/run-launch.js';
import { runGateChecks, type GateCheckResult } from './gate-checks.js';
import { readsDoneByCode } from './workflow-writing.js';
import { failedAttempt } from './gate-decision.js';
import { knownGoodAsk } from './known-good-ask.js';
import {
  changeVersionStatus,
  findAgentModelByNames,
  hasLivePersonVersion,
  lockVersionForVerdict,
  readGateRunJudgment,
  readVersionForGate,
  supersedeOlderVersions,
  type Scope,
  type VersionStatusFields,
} from './repository.js';

/**
 * The gate's verdict: one transaction that changes the version's status with its audit
 * fact, and supersedes the workflow's older versions when it becomes ready.
 * It never ends onboarding: a finished generation does.
 */

export type GateVerdict =
  | {
      readonly kind: 'ready';
      /**
       * The known-good repeat with the fewest product-touching steps; absent
       * for a version an attempt proved, which has no run.
       */
      readonly shortest?: { readonly steps: number; readonly runId: string };
    }
  | {
      readonly kind: 'needs_attention';
      readonly reason: Extract<
        WorkflowAttentionReason,
        'known_good_failed' | 'gate_failed'
      >;
      /** The sentence an Admin reads: which step or check, and why. */
      readonly statusReason: string;
    };

export type VerdictOutcome =
  /** The version is no longer one a gate decides (superseded meanwhile). */
  | { readonly kind: 'not_gated' }
  | {
      readonly kind: 'recorded';
      /**
       * The verdict made the version ready, so its scenarios are due now; a
       * ready version proven again is not.
       */
      readonly turnedReady: boolean;
    };

/**
 * The known-good run's agent, by catalogue name: an agent given the steps
 * explicitly. Claude Code × Haiku 5.5,
 * picked by a measured test (2026-11-09) of eight agent × model pairs on
 * three jobs (a config edit, an API call with a test key, a public API),
 * three runs each, judged by the file left and the product's own response:
 * Haiku did all 9 at $0.002 a run in 11 s; Opus 5.5, the old pick, did all 9
 * at $0.090 a run in 47 s.
 */
export const KNOWN_GOOD_AGENT = {
  agent: 'claude-code',
  model: 'claude-haiku-5-5',
} as const;

/**
 * How many known-good runs a gate launches; every one must do the job, so a
 * flaky workflow fails its gate. Set at 3 by the user;
 * the paid test P4 (three known-good runs of one Mailer workflow and one
 * do-nothing run) must confirm it before the release.
 */
export const KNOWN_GOOD_REPEATS = 3;

/**
 * One fixed buffer on top of a run's own time budget: the queue before the
 * run starts and its judging after. A gate waits this long for each run.
 */
export const GATE_WAIT_BUFFER_SECONDS = 24 * 60 * 60;

const VERSION_STATUS_CHANGED = 'workflow_version.status_changed';
const VERSION_RESOURCE = 'workflow_version';
const GATE_ATTRIBUTION: AuditAttribution = {
  caller: { type: 'system', ref: 'workflow-gates' },
  authorityUserId: null,
  authenticationMode: 'system',
};

export interface GateService {
  recordVerdict(
    scope: Scope,
    versionId: string,
    verdict: GateVerdict,
  ): Promise<VerdictOutcome>;
}

export function createGateService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): GateService {
  const { database, audits = auditWriter, now = () => new Date() } = input;

  return {
    recordVerdict(scope, versionId, verdict) {
      const at = now();
      return database.transaction().execute(async (tx) => {
        const version = await lockVersionForVerdict(tx, scope, versionId);
        if (version === undefined || version.status === 'superseded')
          return { kind: 'not_gated' as const };

        const fact = (resourceId: string, status: WorkflowVersionStatus) => ({
          orgId: scope.orgId,
          attribution: GATE_ATTRIBUTION,
          action: VERSION_STATUS_CHANGED,
          resourceType: VERSION_RESOURCE,
          resourceId,
          metadata: { workspaceId: scope.workspaceId, status },
          correlationId: null,
        });
        const fields = (
          status: WorkflowVersionStatus,
          reason: { attention: WorkflowAttentionReason; text: string } | null,
        ): VersionStatusFields => ({
          ...buildStatusChange({ status, changedBy: null, now: at }),
          attention_reason: reason?.attention ?? null,
          status_reason: reason?.text ?? null,
        });

        // A person's version stays in use until a person edits again
        // (decided 2026-11-21), so a generated version beside one is never
        // used: it is superseded rather than turned ready, which would also
        // make a second ready version (the one-ready index).
        if (
          version.created_by === null &&
          (await hasLivePersonVersion(tx, scope, version.workflow_id))
        ) {
          await changeVersionStatus(tx, scope, {
            versionId,
            expected: version.status,
            fields: fields('superseded', null),
          });
          await audits.append(tx, fact(versionId, 'superseded'));
          return { kind: 'recorded' as const, turnedReady: false };
        }
        const turnedReady =
          verdict.kind === 'ready' && version.status !== 'ready';
        if (verdict.kind === 'ready') {
          if (turnedReady) {
            const superseded = await supersedeOlderVersions(tx, scope, {
              workflowId: version.workflow_id,
              olderThan: version.version,
              fields: fields('superseded', null),
            });
            await changeVersionStatus(tx, scope, {
              versionId,
              expected: version.status,
              fields: fields('ready', null),
            });
            await audits.appendMany(tx, [
              ...superseded.map((id) => fact(id, 'superseded')),
              fact(versionId, 'ready'),
            ]);
          }
        } else if (
          version.status !== 'needs_attention' ||
          version.attention_reason !== verdict.reason ||
          version.status_reason !== verdict.statusReason
        ) {
          await changeVersionStatus(tx, scope, {
            versionId,
            expected: version.status,
            fields: fields('needs_attention', {
              attention: verdict.reason,
              text: verdict.statusReason,
            }),
          });
          await audits.append(tx, fact(versionId, 'needs_attention'));
        }

        return { kind: 'recorded' as const, turnedReady };
      });
    },
  };
}

/** The outcomes that say the job was done. */
const DONE: ReadonlySet<SimulationOutcome> = new Set([
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
]);

/** The record store couldn't be opened at start-up, so no gate record can be read. */
export class GateRecordsUnavailableError extends Error {
  override readonly name = 'GateRecordsUnavailableError';
}

/**
 * A proven version does not read done on the record that proved it. The
 * version is a field, which the report carries, never in the message, so
 * every occurrence groups as one issue.
 */
class ProvenVersionNotDoneError extends InvariantViolationError {
  constructor(readonly workflowVersionId: string) {
    super(
      'Checking a proven version failed: it does not read done on the record that proved it',
    );
  }
}

/** A catalogue agent a gate needs is not registered (or was retired). */
export class GateAgentMissingError extends Error {
  override readonly name = 'GateAgentMissingError';
}

export type GateRunJudgment =
  /** No judging pass yet, or one still judging: the gate can't decide. */
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'judged';
      readonly done: boolean;
      readonly productTouchingSteps: number | null;
    };

/** Where a known-good run stopped: the first step it didn't reach, and its failed attempt. */
export interface StoppedAt {
  readonly position: number;
  readonly title: string;
  /**
   * The last request that failed (4xx or 5xx) or command that failed after
   * the step before it was reached; null when the agent tried nothing that
   * failed there.
   */
  readonly attempt: {
    readonly surface: string;
    readonly operation: string;
    /** The response status, or null for a failed command. */
    readonly status: number | null;
  } | null;
}

/** The record a proven version was proven on: the known-good of its gate. */
export type ProofRecord =
  | { readonly kind: 'attempt'; readonly attemptId: string }
  | { readonly kind: 'run'; readonly runId: string };

export interface GateRunService {
  /**
   * Launches the known-good repeats and the do-nothing run, or, for a
   * proven version, the do-nothing run alone with the proof's record;
   * nothing when the version isn't gated.
   */
  launch(
    scope: Scope,
    versionId: string,
  ): Promise<
    | { readonly kind: 'not_gated' }
    | {
        readonly kind: 'launched';
        readonly knownGood: readonly string[];
        readonly doNothing: string;
        /** Set for a proven version: its record stands in for the known-good runs. */
        readonly proof: ProofRecord | null;
      }
  >;
  /** The checks on a proven version's own record. */
  checkProof(
    scope: Scope,
    versionId: string,
    proof: ProofRecord,
  ): Promise<{ readonly checks: readonly GateCheckResult[] }>;
  /** Whether the version was written from the docs (`known-good.failed` is sent only then). */
  fromDocs(scope: Scope, versionId: string): Promise<boolean>;
  readRun(scope: Scope, runId: string): Promise<GateRunJudgment>;
  /** The checks on a known-good record, and where a failed one stopped. */
  checkRun(
    scope: Scope,
    versionId: string,
    runId: string,
  ): Promise<{
    readonly checks: readonly GateCheckResult[];
    /** The first step the run didn't reach, and the response before it. */
    readonly stoppedAt: StoppedAt | null;
  }>;
  /** The capability a version proves, for `workflows/known-good.failed`. */
  capabilityOf(scope: Scope, versionId: string): Promise<string | null>;
}

export function createGateRunService(input: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly snapshots: SnapshotReader;
  /** The record store; absent when it couldn't be opened at start-up. */
  readonly records: Omit<Parameters<typeof loadRecord>[0], 'store'> & {
    readonly store: Parameters<typeof loadRecord>[0]['store'] | undefined;
  };
  readonly timeBudgetSeconds: number;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): GateRunService {
  const { database, audits = auditWriter, now = () => new Date() } = input;

  async function versionOf(scope: Scope, versionId: string) {
    const version = await readVersionForGate(database, scope, versionId);
    if (version === undefined) return undefined;
    return {
      ...version,
      content: readWorkflowContent(version.content),
    };
  }

  return {
    async launch(scope, versionId) {
      const version = await versionOf(scope, versionId);
      if (version === undefined || version.status === 'superseded')
        return { kind: 'not_gated' };
      // Read before the transaction: the snapshot is in the blob store.
      const snapshot = await input.snapshots.readVaultSnapshot(
        scope,
        version.brand_vault_version_id,
      );
      const placement = placementOf(
        snapshot,
        version.product_key,
        await listHeldKeySurfaces(database, scope),
      );
      const ask = knownGoodAsk({
        title: version.title,
        content: version.content,
        productStart: version.product_start,
      });
      const proof = proofOf(version);
      const at = now();
      const outcome = await database.transaction().execute(async (tx) => {
        const agentOf = async (names: { agent: string; model: string }) => {
          const model = await findAgentModelByNames(tx, names);
          if (model === undefined)
            throw new GateAgentMissingError(
              `Launching a gate failed: the catalogue has no ${names.agent} × ${names.model}`,
            );
          return model.id;
        };
        const knownGoodModel = await agentOf(KNOWN_GOOD_AGENT);
        const doNothingModel = await agentOf(DO_NOTHING_AGENT);
        const run = (
          agentModelId: string,
          gateRun: 'known_good' | 'do_nothing',
        ) =>
          launchRun(tx, audits, {
            ...scope,
            agentModelId,
            runKind: 'gate',
            gateRun,
            workflowVersionId: versionId,
            brandVaultVersionId: version.brand_vault_version_id,
            mcpSetting: 'found',
            // Both runs need the key: the version's seeds and state reads
            // run with it, whatever the agent does.
            keyPlacement: placement,
            ask,
            timeBudgetSeconds: input.timeBudgetSeconds,
            attribution: GATE_ATTRIBUTION,
            now: at,
          });
        const knownGood: string[] = [];
        // A proven version's record is its known-good: no known-good run.
        if (proof === null)
          // One after another on the transaction's one connection.
          for (let index = 0; index < KNOWN_GOOD_REPEATS; index += 1)
            // eslint-disable-next-line no-await-in-loop
            knownGood.push((await run(knownGoodModel, 'known_good')).runId);
        const doNothing = (await run(doNothingModel, 'do_nothing')).runId;
        return { kind: 'launched' as const, knownGood, doNothing, proof };
      });
      await input.wakeRunner?.();
      return outcome;
    },

    async readRun(scope, runId) {
      const judgment = await readGateRunJudgment(database, scope, runId);
      if (judgment?.state !== 'judged') return { kind: 'pending' };
      return {
        kind: 'judged',
        done: judgment.outcome !== null && DONE.has(judgment.outcome),
        productTouchingSteps: judgment.productTouchingSteps,
      };
    },

    async checkRun(scope, versionId, runId) {
      const version = await versionOf(scope, versionId);
      if (version === undefined)
        throw new InvariantViolationError(
          'Checking a gate run failed: its workflow was archived or its workspace deleted during the round.',
        );
      const { store } = input.records;
      if (store === undefined)
        throw new GateRecordsUnavailableError(
          'Checking a gate run failed: the simulation record store is not open',
        );
      const record = await loadRecord(
        { ...input.records, store },
        scope,
        runId,
      );
      const evaluation = evaluateWorkflow(record, version.content);
      const index = evaluation.steps.findIndex((step) => !step.reached);
      const step = index === -1 ? undefined : version.content.steps[index];
      return {
        checks: runGateChecks(record, version.content),
        stoppedAt:
          step === undefined
            ? null
            : {
                position: index + 1,
                title: step.title,
                attempt: failedAttempt(
                  record.steps,
                  step,
                  evaluation.steps
                    .slice(0, index)
                    .flatMap((each) =>
                      each.reached && each.seq !== null ? [each.seq] : [],
                    ),
                ),
              },
      };
    },

    async checkProof(scope, versionId, proof) {
      const version = await versionOf(scope, versionId);
      if (version === undefined)
        throw new InvariantViolationError(
          'Checking a proven version failed: its workflow was archived or its workspace deleted during the round.',
        );
      const { store } = input.records;
      if (store === undefined)
        throw new GateRecordsUnavailableError(
          'Checking a proven version failed: the record store is not open',
        );
      const storage = { ...input.records, store };
      const record =
        proof.kind === 'attempt'
          ? await loadAttemptRecord(storage, scope, proof.attemptId)
          : await loadRecord(storage, scope, proof.runId);
      // Proven only because it read done by code on this record when it
      // was written: not reading done now is a fault of ours, never a verdict.
      if (!readsDoneByCode(record, version.content))
        throw new ProvenVersionNotDoneError(versionId);
      return { checks: runGateChecks(record, version.content) };
    },

    async fromDocs(scope, versionId) {
      const version = await versionOf(scope, versionId);
      if (version === undefined) return false;
      const from = version.content.writtenFrom;
      // A version 1 document of generation's was drafted from the docs.
      return (
        from?.kind === 'docs' || (from === null && version.created_by === null)
      );
    },

    async capabilityOf(scope, versionId) {
      return (
        (await readVersionForGate(database, scope, versionId))
          ?.capability_key ?? null
      );
    },
  };
}

/** A proven version's proof, from its own row; null for any other. */
function proofOf(version: {
  readonly basis: string | null;
  readonly proven_attempt_id: string | null;
  readonly proven_run_id: string | null;
}): ProofRecord | null {
  if (version.basis !== 'proven') return null;
  if (version.proven_attempt_id !== null)
    return { kind: 'attempt', attemptId: version.proven_attempt_id };
  if (version.proven_run_id !== null)
    return { kind: 'run', runId: version.proven_run_id };
  throw new InvariantViolationError(
    'A proven version names neither the attempt nor the run that proved it.',
  );
}

/** Where the product's key goes (`keyPlacementOf`); none without one, or without a live key held on it. */
function placementOf(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  heldKeys: ReadonlySet<string>,
) {
  const placement = keyPlacementOf(snapshot, productKey, heldKeys);
  if (placement === undefined)
    throw new InvariantViolationError(
      'Launching a gate failed: the workflow names a product its vault version does not have',
    );
  return placement;
}
