import type { RecordingSummaryRequest } from './recording-summary-events.js';
import type { WakeRunner } from './work-events.js';
import {
  isReservedRuntimeEnvVar,
  SAVED_SIGN_IN_STALE,
  simulationGatewayAddress,
  readWorkflowContent,
  type SimulationAssignment,
  type SimulationHeartbeat,
  type SimulationLeaseResponse,
  type SimulationProviderRefusalReason,
  type SimulationReport,
  type SimulationReportResponse,
  type WorkflowContent,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import {
  mintSimulationRunToken,
  SIMULATION_RUN_TOKEN_MARGIN_SECONDS,
  simulationRunTokenBaseUrl,
} from '@agentrail/simulation-tokens';
import { ZodError } from 'zod';

import { InvariantViolationError } from '../../errors/index.js';
import {
  gettingInRequestedEvent,
  type GettingInRequestedEvent,
  type GettingInRequestedPublisher,
  type SnapshotReader,
} from '../brand-vaults/index.js';
import { clearStaleBrowserState } from '../simulation-credentials/index.js';
import {
  AssignmentBuildError,
  buildAssignments,
  findStaleSignIn,
  type StaleSignIn,
} from './assignment-building.js';
import { findAgentImageReferences } from './catalogue-repository.js';
import {
  closeExecution,
  countCapacityRefusalAttempts,
  countSimulatedUserFiles,
  countStaleSignInAttempts,
  extendLease,
  findExpiredExecutions,
  findRunForEnding,
  findRunForStaleSignIn,
  insertExecutions,
  lockExecutionById,
  markStartedSignedIn,
  recordArtifacts,
  recordStage,
  withNextAttemptNumbers,
} from './execution-repository.js';
import { livePrefixOf } from './live-log.js';
import { reconcilePersonaFailure } from './persona-failure.js';
import {
  reconcileProviderRefusal,
  standingRefusalOf,
} from './provider-refusal.js';
import { providerEnvironmentFor } from './provider-credentials.js';
import { reportedParts, sweptParts, type PartFacts } from './record-parts.js';
import { fingerprintsOf, type FingerprintAttempt } from './run-fingerprints.js';
import { decideRunDisposition, type AttemptOutcome } from './run-policy.js';
import {
  claimQueuedRuns,
  endRun,
  markRunsRunning,
  requeueRun,
} from './run-repository.js';
import {
  currentCorrelation,
  withCorrelation,
} from '../../observability/correlation.js';

const STALE_SIGN_IN_RENEWAL_COOLDOWN_MS = 5 * 60_000;

/**
 * Handing work out and taking one ending back.
 *
 * **Nothing assigns work; runners ask for it.** This service does not know how
 * many runner hosts exist, which are alive, or how full each one is. A host
 * that is not asking gets nothing, and that is the entire reason a second host
 * costs nothing to add.
 *
 * **The runner is never handed a tenant.** It holds a run id and an execution
 * id, both minted here, and every later call re-derives the organization and
 * workspace from the execution row. A runner cannot name a workspace, so it
 * cannot name the wrong one.
 */

/**
 * A run that ended, to be judged. Sent only after its ending has committed.
 * `executionId` is the attempt that ended it: a run the provider's refusal
 * sent back to the queue ends again with another attempt, and is judged again.
 */
export interface EndedRun {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly executionId: string;
}

/**
 * Asks for an ended run to be judged. This module does not know what judging
 * is; it says a run with a prompt ended, after the ending is stored.
 */
export interface JudgingRequests {
  request(run: EndedRun): Promise<void>;
}

/**
 * A judging request that could not be sent. The ending it followed stands;
 * the daily judging backstop finds the run and asks again.
 */
export class JudgingRequestNotSentError extends Error {
  override readonly name = 'JudgingRequestNotSentError';

  constructor(
    readonly runId: string,
    options: ErrorOptions,
  ) {
    super('an ended run could not be sent to judging', options);
  }
}

class RecordingSummaryRequestNotSentError extends Error {
  override readonly name = 'RecordingSummaryRequestNotSentError';

  constructor(
    readonly executionId: string,
    options: ErrorOptions,
  ) {
    super(
      'Could not queue a recording summary for the ended execution',
      options,
    );
  }
}

/**
 * A run found its saved sign-in stale, and the state was cleared (or the
 * token was marked for renewal), but getting in could not be asked to renew
 * it. Runs that need the login wait until the next getting in saves one.
 */
export class SignInRenewalNotRequestedError extends Error {
  override readonly name = 'SignInRenewalNotRequestedError';

  constructor(
    readonly runId: string,
    options: ErrorOptions,
  ) {
    super('getting in could not be asked to renew a stale sign-in', options);
  }
}

/**
 * A run found its saved sign-in stale, and the login it was given could not
 * be found again -- its vault snapshot would not read -- so nothing was
 * cleared. The next run given the same state finds it stale too.
 */
export class StaleSignInUnreadError extends Error {
  override readonly name = 'StaleSignInUnreadError';

  constructor(
    readonly runId: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(`a stale sign-in could not be cleared: ${reason}`, options);
  }
}

/**
 * An attempt whose runner stopped renewing its lease, closed by the sweep.
 * Nothing retries the runner back to life: the host died, lost its network or
 * stopped its loop, and only a person can find out which. The run itself may
 * be queued again; this is the report that says its host went quiet.
 */
export class SimulationLeaseExpiredError extends Error {
  override readonly name = 'SimulationLeaseExpiredError';

  constructor(
    readonly runId: string,
    readonly executionId: string,
    readonly leaseExpiredAt: Date,
  ) {
    super(
      'Running a simulation attempt failed: its runner stopped renewing the lease',
    );
  }
}

/**
 * A readiness gate's run whose last attempt, too, ended because its
 * simulated user could not answer the agent (`persona-failure.ts`): it ends
 * `interrupted` with no result, never judged, and the gate waiting on it
 * leaves its version gating for re-proving. Each failure that caused it was reported by
 * the persona route as it happened; this says the run itself was lost.
 */
export class SimulationRunLostToPersonaError extends Error {
  override readonly name = 'SimulationRunLostToPersonaError';
  readonly runId: string;
  readonly executionId: string;
  readonly attempt: number;
  readonly runKind: string;
  /** `known_good` or `do_nothing` on a readiness gate's run, else null. */
  readonly gateRun: string | null;

  constructor(input: {
    readonly runId: string;
    readonly executionId: string;
    readonly attempt: number;
    readonly runKind: string;
    readonly gateRun: string | null;
  }) {
    super(
      'Running a simulation failed: its simulated user could not answer the agent on its last attempt, so the run ended with no result',
    );
    this.runId = input.runId;
    this.executionId = input.executionId;
    this.attempt = input.attempt;
    this.runKind = input.runKind;
    this.gateRun = input.gateRun;
  }
}

/** A run that exhausted its attempts or could not retry a provider refusal. */
export class SimulationRunLostToProviderRefusalError extends Error {
  override readonly name = 'SimulationRunLostToProviderRefusalError';

  constructor(
    readonly runId: string,
    readonly executionId: string,
    readonly attempt: number,
    readonly reason: SimulationProviderRefusalReason,
  ) {
    super(
      'Running a simulation failed: the AI model provider refused its requests on its last attempt, so the run ended with no result',
    );
  }
}

export class SimulationRunLostToStaleSignInError extends Error {
  override readonly name = 'SimulationRunLostToStaleSignInError';
  readonly runId: string;
  readonly executionId: string;
  readonly attempt: number;
  readonly runKind: string;
  readonly gateRun: string | null;

  constructor(input: {
    readonly runId: string;
    readonly executionId: string;
    readonly attempt: number;
    readonly runKind: string;
    readonly gateRun: string | null;
  }) {
    super(
      'Running a simulation failed: its saved sign-in remained stale after renewal attempts were blocked or exhausted, so the run ended with no result',
    );
    this.runId = input.runId;
    this.executionId = input.executionId;
    this.attempt = input.attempt;
    this.runKind = input.runKind;
    this.gateRun = input.gateRun;
  }
}

export interface SimulationExecutionDependencies {
  readonly database: DatabaseRuntime['db'];
  readonly wakeRunner?: WakeRunner | undefined;
  readonly requestRecordingSummary?: (
    scope: RecordingSummaryRequest,
  ) => Promise<unknown>;
  /** How long a claim or heartbeat buys. Convention: 60s, heartbeat at 20s. */
  readonly leaseSeconds: number;
  /**
   * How many times a run whose attempt did not produce an answer is attempted
   * again. A guess, stated once, and nowhere near a migration.
   */
  readonly maxAttempts: number;
  /**
   * Shared with the credential gateway, which verifies what this mints. This
   * module holds no provider keys -- only the ability to say that a
   * particular attempt of a particular run is allowed to spend.
   */
  readonly runTokenSecret: string;
  /**
   * Where the gateway is, as a container can reach it. May end in `/`:
   * `simulationRunTokenBaseUrl` trims trailing slashes.
   */
  readonly gatewayBaseUrl: string;
  /** How many expired leases one sweep closes. Bounds the job, not the queue. */
  readonly sweepBatchSize?: number;
  readonly judging: JudgingRequests;
  /**
   * Where each claimed run's vault snapshot is read from; absent where the
   * store it is in is not configured.
   */
  readonly snapshots: SnapshotReader | undefined;
  /** Decrypts a claimed run's test credential. */
  readonly testCredentialKey: Buffer;
  /** Logs and reports a failure without changing the outcome it followed. */
  readonly reportFailure: (error: Error) => void;
  /**
   * Asks getting in to renew a login whose saved sign-in a run found stale.
   * Absent on the lease sweep's service, which takes no report.
   */
  readonly gettingIn?: GettingInRequestedPublisher;
  readonly now?: () => Date;
  readonly random?: () => number;
}

export interface SimulationExecutionService {
  claim(input: {
    runnerId: string;
    capacity: number;
    egressAddress?: string | null;
  }): Promise<SimulationAssignment[]>;
  heartbeat(input: SimulationHeartbeat): Promise<SimulationLeaseResponse>;
  report(input: SimulationReport): Promise<SimulationReportResponse>;
  /** Closes attempts nobody is renewing. Returns how many it closed. */
  expireDeadLeases(): Promise<number>;
}

export function createSimulationExecutionService(
  deps: SimulationExecutionDependencies,
): SimulationExecutionService {
  const now = deps.now ?? (() => new Date());
  const sweepBatchSize = deps.sweepBatchSize ?? 100;
  const leaseFrom = (at: Date): Date =>
    new Date(at.getTime() + deps.leaseSeconds * 1000);
  // Read once, so an address that is neither http nor https stops the API at
  // startup rather than every claim.
  const gateway = simulationGatewayAddress(deps.gatewayBaseUrl);

  return {
    async claim(input) {
      const claimed = await deps.database
        .transaction()
        .execute(async (transaction) => {
          const at = now();
          const runs = await claimQueuedRuns(transaction, input.capacity, at);
          if (runs.length === 0) return [];

          const leaseExpiresAt = leaseFrom(at);
          const numbered = await withNextAttemptNumbers(transaction, runs);

          // Where each image is fetched from. Its own statement, so the claim's
          // `for update` does not also lock the agent rows every claim reads.
          const references = new Map(
            (
              await findAgentImageReferences(
                transaction,
                runs.map((run) => run.agent_id),
              )
            ).map((row) => [row.id, row.image_reference]),
          );

          const inserted = await insertExecutions(
            transaction,
            numbered.map((run) => ({
              orgId: run.org_id,
              workspaceId: run.workspace_id,
              runId: run.id,
              attempt: run.attempt,
              runnerId: input.runnerId,
              egressAddress: input.egressAddress ?? null,
              leaseExpiresAt,
              startedAt: at,
            })),
          );

          const executionByRun = new Map(
            inserted.map((row) => [row.run_id, row.id]),
          );
          const dispatched = runs.map((run) => {
            const executionId = required(
              executionByRun.get(run.id),
              `run ${run.id} was claimed but no execution row came back for it`,
            );
            // Minted per attempt, and worth nothing outside it. A retry gets a
            // fresh one, so a container the system has given up on cannot spend
            // on the attempt that replaced it.
            //
            // The runner is told when it dies, because it cannot read the token
            // and preparing a run is not bounded: a container started too late
            // would hand its agent a credential that expires mid-run.
            const credentialExpiresAt = new Date(
              at.getTime() +
                (run.time_budget_seconds +
                  SIMULATION_RUN_TOKEN_MARGIN_SECONDS) *
                  1000,
            );
            const token = mintSimulationRunToken({
              secret: deps.runTokenSecret,
              executionId,
              provider: run.provider,
              expiresAt: credentialExpiresAt,
              byokCredentialId: run.byok_provider_credential_id ?? undefined,
            });
            return {
              run,
              executionId,
              token,
              credentialExpiresAt,
              imageReference: required(
                references.get(run.agent_id),
                `run ${run.id} froze agent ${run.agent_id}, which the catalogue no longer has`,
              ),
              environment: required(
                providerEnvironmentFor({
                  provider: run.provider,
                  gatewayBaseUrl: deps.gatewayBaseUrl,
                  token,
                }),
                `run ${run.id} froze provider ${run.provider}, which nothing knows how to reach`,
              ),
            };
          });

          await markRunsRunning(transaction, {
            assignments: dispatched.map(({ run, executionId }) => ({
              orgId: run.org_id,
              workspaceId: run.workspace_id,
              runId: run.id,
              executionId,
            })),
            now: at,
          });

          return dispatched.map((one) => ({ ...one, leaseExpiresAt }));
        });

      // Built after the claim commits, never inside it: the build reads the
      // vault's snapshot from storage, and a network call must not hold the
      // claim's locks. A run whose build fails
      // is left out of the answer, reported with the build's reason, and
      // ended could_not_start with its customer sentence (`closeUnbuilt`):
      // no machine ever took it.
      const built = await buildAssignments(
        {
          database: deps.database,
          snapshots: deps.snapshots,
          testCredentialKey: deps.testCredentialKey,
        },
        claimed.map(({ run, token }) => ({
          run,
          token,
          personaBaseUrl: simulationRunTokenBaseUrl({
            gatewayBaseUrl: deps.gatewayBaseUrl,
            token,
            suffix: '',
          }),
        })),
      );
      const assignments: SimulationAssignment[] = [];
      const unbuilt: {
        executionId: string;
        cause: string;
        passing: boolean;
      }[] = [];
      const signedIn: Parameters<typeof markStartedSignedIn>[1][number][] = [];
      for (const one of claimed) {
        const { run, executionId, environment } = one;
        const result = built.get(run.id);
        if (result === undefined || result instanceof AssignmentBuildError) {
          const error =
            result ??
            new AssignmentBuildError(run.id, 'it was claimed but not built');
          withCorrelation(
            {
              ...currentCorrelation(),
              orgId: run.org_id,
              workspaceId: run.workspace_id,
              simulationRunId: run.id,
            },
            () => {
              deps.reportFailure(error);
            },
          );
          // The customer's sentence: the build's reason is in the report.
          unbuilt.push({
            executionId,
            cause: error.sentence,
            passing: error.passing,
          });
          continue;
        }
        const { keyEnvironment, startedSignedIn, ...parts } = result;
        if (startedSignedIn)
          signedIn.push({
            orgId: run.org_id,
            workspaceId: run.workspace_id,
            executionId,
          });
        assignments.push({
          runId: run.id,
          executionId,
          promptText: run.prompt_text,
          // The digest the run froze, fetched through wherever that image
          // lives today. A digest is content-addressed, so the locator
          // cannot change what starts.
          image: `${one.imageReference}@${run.agent_image_digest}`,
          model: run.model,
          // The prepared image and its commit, frozen at launch, so every
          // attempt starts from the same code. The run's own check holds
          // the three together.
          ...(run.prepared_image_reference !== null &&
          run.prepared_image_digest !== null &&
          run.repository_commit !== null
            ? {
                repository: {
                  preparedImage: `${run.prepared_image_reference}@${run.prepared_image_digest}`,
                  commit: run.repository_commit,
                },
              }
            : {}),
          timeBudgetSeconds: run.time_budget_seconds,
          environment: {
            ...environment,
            ...Object.fromEntries(
              Object.entries(keyEnvironment).filter(
                ([name]) => !isReservedRuntimeEnvVar(name),
              ),
            ),
          },
          gateway,
          credentialExpiresAt: one.credentialExpiresAt.toISOString(),
          recordPrefix: `records/${run.id}/${executionId}/`,
          // Where the runner keeps the agent's log while it works, for the
          // live route to read; gone once the ending is accepted.
          livePrefix: livePrefixOf(run.id, executionId),
          leaseExpiresAt: one.leaseExpiresAt.toISOString(),
          ...parts,
        });
      }
      // Before the runner is answered, so an ending never reads a run as
      // not signed in that started signed in.
      await markStartedSignedIn(deps.database, signedIn);
      for (const { executionId, cause, passing } of unbuilt) {
        // One transaction each, as the sweep closes each attempt.
        // eslint-disable-next-line no-await-in-loop
        const ended = await closeUnbuilt(deps.database, {
          executionId,
          cause,
          passing,
          maxAttempts: deps.maxAttempts,
          now: now(),
        });
        // eslint-disable-next-line no-await-in-loop -- wake once the attempt has committed
        await deps.wakeRunner?.();
        // eslint-disable-next-line no-await-in-loop
        if (ended) await requestJudging(ended);
      }
      return assignments;
    },

    heartbeat: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const execution = await lockExecutionById(
          transaction,
          input.executionId,
        );
        const at = now();
        if (
          !held(execution) ||
          execution.run_state !== 'running' ||
          execution.org_status !== 'active'
        )
          return { kind: 'lost' as const };

        const leaseExpiresAt = leaseFrom(at);
        await extendLease(transaction, {
          orgId: execution.org_id,
          workspaceId: execution.workspace_id,
          runId: execution.run_id,
          executionId: execution.id,
          leaseExpiresAt,
          now: at,
        });

        // The stage arrives with the runner's own time for when it entered.
        // Writing it from the heartbeat rather than only from the final report
        // is what leaves a trace of how far an attempt got when that attempt
        // never gets to send a report at all.
        await recordStage(transaction, {
          orgId: execution.org_id,
          workspaceId: execution.workspace_id,
          runId: execution.run_id,
          executionId: execution.id,
          stage: input.stage,
          enteredAt: new Date(input.enteredAt),
        });

        return {
          kind: 'held' as const,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        };
      }),

    async report(input) {
      // Read before the transaction: finding the login again reads the
      // vault's snapshot from storage, which must not hold the ending's locks.
      const stale = await staleSignInOf(input);
      const outcome = await deps.database
        .transaction()
        .execute(async (transaction) => {
          const execution = await lockExecutionById(
            transaction,
            input.executionId,
          );
          if (!execution) return { kind: 'lost' as const };

          // Already closed, by one of exactly two writers, and which one decides
          // the answer.
          //
          // A runner closed it: this is the same report arriving twice, because
          // the first response was lost on the way back. Everything it carries
          // is already stored, so saying `replayed` is the truth and the runner
          // may clean up.
          //
          // The sweep closed it: the run gave this attempt up and moved on, so
          // this is a FIRST delivery of an answer nobody wants. `lost` is what
          // stops the runner treating it as accepted and deleting the only local
          // copy of a record now under a prefix no row names.
          //
          // The two used to be told apart by comparing endings, which collides:
          // the sweep writes `interrupted` and a runner reports `interrupted`
          // for a container that outlived the client reading it, a Docker
          // failure after output, and anything thrown inside its sequence.
          if (execution.ended_at !== null) {
            return execution.closed_by === 'runner'
              ? { kind: 'replayed' as const }
              : { kind: 'lost' as const };
          }

          // The fence. A later attempt owning the run is the one case where a
          // living runner's report is refused, because accepting it would let a
          // runner that lost its lease overwrite a finished run.
          if (execution.current_execution_id !== execution.id) {
            return { kind: 'lost' as const };
          }

          const at = now();
          const scope = {
            orgId: execution.org_id,
            workspaceId: execution.workspace_id,
            runId: execution.run_id,
          };
          const attempt = { ...scope, executionId: execution.id };
          const endedAt = new Date(input.endedAt);
          // A refusal by the AI model provider that still stands, or the
          // simulated user failing to answer, makes the ending ours rather
          // than the agent's, before either is written.
          const { personaEnded, ...ending } = reconcileEnding(
            execution,
            input,
            endedAt,
          );
          const recordParts = reportedParts(
            input.parts,
            await countSimulatedUserFiles(transaction, attempt),
          );

          await closeExecution(transaction, {
            ...scope,
            executionId: execution.id,
            ending: ending.ending,
            cause: ending.cause,
            endedAt,
            repositoryCommit: input.repositoryCommit ?? null,
            agentReportedVersion: input.agentReportedVersion ?? null,
            // Only when something was stored. The prefix is deterministic, so
            // writing it regardless would name a location holding nothing, and
            // a reader following it could not tell "the attempt produced
            // nothing" from "its objects were lost" -- which is the distinction
            //  exists to keep. The sweep path already gets this right.
            recordPrefix:
              input.artifacts.length > 0
                ? `records/${execution.run_id}/${execution.id}/`
                : null,
            recordParts,
            cpus: input.cpus,
            memoryBytes: BigInt(input.memoryBytes),
            closedBy: 'runner',
            now: at,
          });

          // Resolve the stale sign-in before committing the disposition so a
          // requeued run can be held until getting in renews the cleared state.
          const staleResolution =
            ending.ending === 'could_not_start' &&
            ending.cause === SAVED_SIGN_IN_STALE
              ? await clearStaleSignIn(transaction, {
                  ...scope,
                  givenBefore: execution.started_at,
                  stale,
                })
              : undefined;
          const renewalEvent = staleResolution?.event;

          for (const stage of input.stages) {
            // Sequential: one statement per stage against the same transaction,
            // which runs on one connection. Concurrency here is a correctness
            // bug, not an optimisation, and the set is at most three.
            // eslint-disable-next-line no-await-in-loop
            await recordStage(transaction, {
              ...scope,
              executionId: execution.id,
              stage: stage.stage,
              enteredAt: new Date(stage.enteredAt),
            });
          }

          await recordArtifacts(
            transaction,
            input.artifacts.map((artifact) => ({
              ...scope,
              executionId: execution.id,
              kind: artifact.kind,
              storageKey: artifact.storageKey,
              byteCount: BigInt(artifact.byteCount),
              sha256: artifact.sha256,
            })),
          );

          const disposition = await applyDisposition(transaction, {
            ...scope,
            ending: ending.ending,
            cause: ending.cause,
            endedAt,
            providerRefusal: ending.refusal,
            providerRetryAt: ending.retryAt,
            attempt: execution.attempt,
            maxAttempts: deps.maxAttempts,
            staleSignInAttempts: await countStaleSignInAttempts(
              transaction,
              scope,
            ),
            staleSignInRenewalBlocked: staleResolution?.circuitBroken ?? false,
            capacityRefusalAttempts: await countCapacityRefusalAttempts(
              transaction,
              scope,
            ),
            fingerprints: await fingerprintsOf(transaction, attempt, {
              cpus: input.cpus,
              memoryBytes: input.memoryBytes,
              harnessVersion: input.agentReportedVersion ?? null,
            }),
            now: at,
            random: deps.random,
          });

          let loss: Error | undefined;
          if (disposition === 'ended') {
            const details = {
              ...attempt,
              attempt: execution.attempt,
              runKind: execution.run_kind,
              gateRun: execution.gate_run,
            };
            if (personaEnded) {
              loss = new SimulationRunLostToPersonaError(details);
            } else if (
              ending.ending === 'interrupted' &&
              ending.refusal !== null
            ) {
              loss = new SimulationRunLostToProviderRefusalError(
                attempt.runId,
                attempt.executionId,
                execution.attempt,
                ending.refusal,
              );
            } else if (
              ending.ending === 'could_not_start' &&
              ending.cause === SAVED_SIGN_IN_STALE
            ) {
              loss = new SimulationRunLostToStaleSignInError(details);
            }
          }

          return {
            kind: 'recorded' as const,
            attempt,
            renewal:
              renewalEvent === undefined
                ? undefined
                : { runId: execution.run_id, event: renewalEvent },
            // A baseline run measures a harness's own overhead and is never
            // judged.
            ended:
              disposition === 'ended' && execution.run_kind !== 'baseline'
                ? attempt
                : undefined,
            // Its last attempt, too, ended for our failure: the run has no
            // result, and a gate waiting on it stays pending.
            lost: loss === undefined ? undefined : { ...scope, error: loss },
          };
        });
      if (outcome.kind !== 'recorded') return outcome;
      try {
        await deps.requestRecordingSummary?.(outcome.attempt);
      } catch (cause) {
        deps.reportFailure(
          new RecordingSummaryRequestNotSentError(outcome.attempt.executionId, {
            cause,
          }),
        );
      }
      await deps.wakeRunner?.();
      const { lost } = outcome;
      if (lost !== undefined) {
        // The runner's report names no run: the report names this one.
        withCorrelation(
          {
            ...currentCorrelation(),
            orgId: lost.orgId,
            workspaceId: lost.workspaceId,
            simulationRunId: lost.runId,
          },
          () => {
            deps.reportFailure(lost.error);
          },
        );
      }
      if (stale.kind === 'unread') {
        deps.reportFailure(
          new StaleSignInUnreadError(stale.runId, stale.reason, {
            cause: stale.cause,
          }),
        );
      }
      if (outcome.renewal) await requestRenewal(outcome.renewal);
      if (outcome.ended) await requestJudging(outcome.ended);
      return { kind: 'recorded' as const };
    },

    async expireDeadLeases() {
      const at = now();
      const expired = await findExpiredExecutions(deps.database, {
        now: at,
        limit: sweepBatchSize,
      });

      let closed = 0;
      for (const execution of expired) {
        // Sequential, and one transaction each, so a row that cannot be closed
        // -- a constraint we did not foresee, a lock we cannot take -- stops
        // itself and nothing else. A batch in one transaction would make every
        // expired lease hostage to the worst row in it.
        // eslint-disable-next-line no-await-in-loop
        const result = await closeAbandoned(deps.database, {
          executionId: execution.id,
          leaseExpiredAt: execution.lease_expires_at,
          maxAttempts: deps.maxAttempts,
          now: now(),
          random: deps.random,
        });
        if (result.closed) {
          // eslint-disable-next-line no-await-in-loop -- the closed lease committed
          await deps.wakeRunner?.();
          closed += 1;
          // The sweep's own ids name no run: the report names this one.
          withCorrelation(
            {
              ...currentCorrelation(),
              orgId: execution.org_id,
              workspaceId: execution.workspace_id,
              simulationRunId: execution.run_id,
            },
            () => {
              deps.reportFailure(
                new SimulationLeaseExpiredError(
                  execution.run_id,
                  execution.id,
                  execution.lease_expires_at,
                ),
              );
            },
          );
        }
        // eslint-disable-next-line no-await-in-loop
        if (result.ended) await requestJudging(result.ended);
      }
      return closed;
    },
  };

  /**
   * The login a run that reported its saved sign-in stale was given, when
   * it did; `none` for every other report.
   */
  async function staleSignInOf(input: SimulationReport): Promise<StaleSignIn> {
    if (
      input.ending !== 'could_not_start' ||
      input.endingCause !== SAVED_SIGN_IN_STALE
    )
      return { kind: 'none' };
    // An attempt that is not there is answered `lost` by the transaction.
    const run = await findRunForStaleSignIn(deps.database, input.executionId);
    if (run === undefined) return { kind: 'none' };
    return findStaleSignIn(
      {
        database: deps.database,
        snapshots: deps.snapshots,
        testCredentialKey: deps.testCredentialKey,
      },
      {
        orgId: run.org_id,
        workspaceId: run.workspace_id,
        runId: run.run_id,
        productKey: run.product_key,
        vaultVersionId: run.brand_vault_version_id,
        keyPlacement: run.key_placement,
        content: run.content,
        startedSignedIn: run.started_signed_in,
      },
    );
  }

  /** After the ending commits: getting in is asked once per stale sign-in. */
  async function requestRenewal(renewal: {
    readonly runId: string;
    readonly event: GettingInRequestedEvent;
  }): Promise<void> {
    // Outside the send's catch: a service built without the publisher is
    // our wiring bug, never a renewal that failed to send.
    const gettingIn = required(
      deps.gettingIn,
      'a report was taken by an execution service with no getting-in publisher',
    );
    try {
      await gettingIn.publish(renewal.event);
    } catch (error: unknown) {
      // Inngest's send throws plain errors (a refused or unanswered send,
      // `fetch`'s own), so every error of this one call is the send's.
      deps.reportFailure(
        new SignInRenewalNotRequestedError(renewal.runId, { cause: error }),
      );
    }
  }

  /**
   * After the ending committed, never inside it: a network call must not hold
   * the run's lock or outlive an ending that rolled back. A send that fails is
   * logged and reported, and the ending stands -- the runner is never asked to
   * repeat a report that was saved; the daily backstop asks again.
   */
  async function requestJudging(run: EndedRun): Promise<void> {
    try {
      await deps.judging.request(run);
    } catch (error: unknown) {
      deps.reportFailure(
        new JudgingRequestNotSentError(run.runId, { cause: error }),
      );
    }
  }
}

/**
 * Clears the stale state the run was given, once: only while it is still
 * that state (`clearStaleBrowserState`), so of ten runs reporting the same
 * state stale the first clears it and asks for one renewal, and the others
 * find it gone. A sign-in token has no state to clear: its renewal carries
 * an event id made of the token's row and its last save, so a burst of runs
 * on one token version asks once (Inngest drops a repeated id for a day).
 */
async function clearStaleSignIn(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly givenBefore: Date;
    readonly stale: StaleSignIn;
  },
): Promise<{
  readonly event?: GettingInRequestedEvent;
  readonly circuitBroken: boolean;
}> {
  const { stale } = input;
  if (stale.kind === 'none' || stale.kind === 'unread')
    return { circuitBroken: false };

  // A sign-in that failed this soon after it was saved would renew in a loop.
  const ageAtStart = input.givenBefore.getTime() - stale.updatedAt.getTime();
  if (ageAtStart >= 0 && ageAtStart < STALE_SIGN_IN_RENEWAL_COOLDOWN_MS)
    return { circuitBroken: true };

  const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
  if (stale.kind === 'state') {
    const cleared = await clearStaleBrowserState(executor, {
      ...scope,
      id: stale.credentialId,
      givenBefore: input.givenBefore,
    });
    return cleared
      ? {
          circuitBroken: false,
          event: gettingInRequestedEvent({
            ...scope,
            reason: 'state_stale',
            // A renewal signs in again with the login we hold.
            canSignUp: false,
            surfaceEntityId: stale.surfaceEntityId,
          }),
        }
      : { circuitBroken: false };
  }
  return {
    circuitBroken: false,
    event: {
      ...gettingInRequestedEvent({
        ...scope,
        reason: 'state_stale',
        // A renewal signs in again with the login we hold.
        canSignUp: false,
        surfaceEntityId: stale.loginSurfaceEntityId,
      }),
      id: `state-stale-${stale.credentialId}-${String(stale.updatedAt.getTime())}`,
    },
  };
}

type LockedExecution = NonNullable<
  Awaited<ReturnType<typeof lockExecutionById>>
>;

/**
 * The ending an attempt keeps: the provider's refusal first, whose sentence
 * also says whether to try again, then the simulated user's failure.
 * `personaEnded` says the persona's failure replaced the runner's ending.
 */
function reconcileEnding(
  execution: LockedExecution,
  reported: Pick<SimulationReport, 'ending' | 'endingCause'>,
  endedAt: Date,
) {
  const refused = reconcileProviderRefusal({
    ending: reported.ending,
    cause: reported.endingCause,
    endedAt,
    refusal: standingRefusalOf(execution),
  });
  if (refused.changed) return { ...refused, personaEnded: false };
  const persona = reconcilePersonaFailure({
    ending: refused.ending,
    cause: refused.cause,
    runKind: execution.run_kind,
    personaFailedAt: execution.persona_failed_at,
  });
  return {
    ...refused,
    ending: persona.ending,
    cause: persona.cause,
    personaEnded: persona.changed,
  };
}

/**
 * Whether this attempt may still act on its run: it exists, it has not ended,
 * and the run still points at it.
 */
function held(
  execution: LockedExecution | undefined,
): execution is LockedExecution {
  return (
    execution !== undefined &&
    execution.ended_at === null &&
    execution.current_execution_id === execution.id
  );
}

/**
 * A value the schema guarantees is there. It is read rather than defaulted,
 * because every plausible default here is a quieter bug than the throw: an
 * invented attempt number collides on a unique constraint somewhere else, a
 * skipped run is left marked running with nobody working on it, and a missing
 * credential variable starts a container that cannot authenticate and reports
 * it as the agent failing.
 */
function required<T>(value: T | undefined, whatIsBroken: string): T {
  if (value === undefined) throw new InvariantViolationError(whatIsBroken);
  return value;
}

/**
 * What this attempt's ending means for its run: an answer, or another go.
 * Both writes name the state they expect, so a run somebody else already moved
 * is left alone.
 */
async function applyDisposition(
  executor: DatabaseExecutor,
  input: AttemptOutcome & {
    orgId: string;
    workspaceId: string;
    runId: string;
    endedAt: Date;
    /** Written with the ending; unused when the run is requeued. */
    fingerprints: { setup: string; agent: string };
    now: Date;
  },
): Promise<'ended' | 'requeued' | 'left_alone'> {
  const disposition = decideRunDisposition(input);

  if (disposition.kind === 'requeued') {
    await requeueRun(executor, {
      orgId: input.orgId,
      workspaceId: input.workspaceId,
      runId: input.runId,
      retryNotBefore: disposition.retryNotBefore,
      now: input.now,
    });
    return 'requeued';
  }

  const ended = await endRun(executor, {
    orgId: input.orgId,
    workspaceId: input.workspaceId,
    runId: input.runId,
    ending: disposition.ending,
    cause: disposition.cause,
    endedAt: input.endedAt,
    setupFingerprint: input.fingerprints.setup,
    agentFingerprint: input.fingerprints.agent,
    now: input.now,
  });
  // A run somebody else already ended was left alone, and is not this
  // ending's to announce.
  return ended > 0 ? 'ended' : 'left_alone';
}

/**
 * One abandoned attempt, closed in its own transaction.
 *
 * `interrupted` rather than `could_not_start`: the attempt was handed out and
 * may well have had an agent working when its host disappeared.  and
 *  both forbid reporting our own infrastructure's failure as the
 * agent's, and `could_not_start` would claim it never began.
 */
async function closeAbandoned(
  database: DatabaseRuntime['db'],
  input: {
    executionId: string;
    leaseExpiredAt: Date;
    maxAttempts: number;
    now: Date;
    random?: (() => number) | undefined;
  },
): Promise<{ closed: boolean; ended: EndedRun | undefined }> {
  return database.transaction().execute(async (transaction) => {
    const execution = await lockExecutionById(transaction, input.executionId);
    const untouched = { closed: false, ended: undefined };
    // Re-read under the lock: the holder may have reported in the moment
    // between the sweep's read and this transaction.
    if (!execution || execution.ended_at !== null) return untouched;
    if (execution.lease_expires_at >= input.now) return untouched;

    const cause = `The machine running this run stopped responding. It was due to check in by ${input.leaseExpiredAt.toISOString()}.`;
    const attempt = {
      orgId: execution.org_id,
      workspaceId: execution.workspace_id,
      runId: execution.run_id,
      executionId: execution.id,
    };
    const run = await findRunForEnding(transaction, attempt);
    await closeExecution(transaction, {
      orgId: execution.org_id,
      workspaceId: execution.workspace_id,
      runId: execution.run_id,
      executionId: execution.id,
      ending: 'interrupted',
      cause,
      endedAt: input.now,
      // Nothing was reported, so nothing is known. A commit or a version
      // invented here would be a claim about an attempt we never heard from.
      repositoryCommit: null,
      agentReportedVersion: null,
      recordPrefix: null,
      // Every part the run could have produced, with only what is known. A
      // runner can store its record and then lose only the report, so this
      // does not say nothing was stored.
      recordParts: sweptParts(
        await partFactsOf(transaction, attempt, run),
        'The machine running this run never reported back, so whether it saved anything is not known.',
      ),
      cpus: null,
      memoryBytes: null,
      closedBy: 'lease_sweep',
      now: input.now,
    });

    // Only the run's current attempt decides the run's fate. An older one
    // expiring after the run already moved on changes nothing.
    if (execution.current_execution_id === execution.id) {
      const standing = standingRefusalOf(execution);
      const refusal =
        standing !== null && standing.at.getTime() <= input.now.getTime()
          ? standing
          : null;
      const disposition = await applyDisposition(transaction, {
        orgId: execution.org_id,
        workspaceId: execution.workspace_id,
        runId: execution.run_id,
        ending: 'interrupted',
        cause,
        endedAt: input.now,
        // A credit or quota refusal standing when the host went quiet is not
        // attempted again; a capacity refusal defers and retries outside the
        // ordinary failure budget.
        providerRefusal: refusal?.reason ?? null,
        providerRetryAt: refusal?.retryAt ?? null,
        attempt: execution.attempt,
        maxAttempts: input.maxAttempts,
        staleSignInAttempts: await countStaleSignInAttempts(
          transaction,
          attempt,
        ),
        staleSignInRenewalBlocked: false,
        capacityRefusalAttempts: await countCapacityRefusalAttempts(
          transaction,
          attempt,
        ),
        // Nothing was reported: the host's CPU, memory and the harness's
        // version are hashed as not reported.
        fingerprints: await fingerprintsOf(transaction, attempt, {
          cpus: null,
          memoryBytes: null,
          harnessVersion: null,
        }),
        now: input.now,
        random: input.random,
      });
      if (disposition === 'ended' && execution.run_kind !== 'baseline') {
        return {
          closed: true,
          ended: {
            orgId: execution.org_id,
            workspaceId: execution.workspace_id,
            runId: execution.run_id,
            executionId: execution.id,
          },
        };
      }
    }
    return { closed: true, ended: undefined };
  });
}

/**
 * An attempt the claim handed out but could not build (a key the workspace
 * never got, a credential that will not decrypt), closed in its own
 * transaction: `could_not_start` with the build's customer sentence
 * (`AssignmentBuildError.sentence`), since no machine
 * ever took it, and not retried, since the same build fails the same way;
 * only the snapshot store's own outage passes, and is attempted again.
 * Before, it was left to its lease, and the sweep ended it "interrupted:
 * the machine stopped responding" (checkpoint 5's Mailer run).
 */
async function closeUnbuilt(
  database: DatabaseRuntime['db'],
  input: {
    executionId: string;
    cause: string;
    /** A cause that passes (the snapshot store's outage): attempted again. */
    passing: boolean;
    maxAttempts: number;
    now: Date;
  },
): Promise<EndedRun | undefined> {
  return database.transaction().execute(async (transaction) => {
    const execution = await lockExecutionById(transaction, input.executionId);
    if (!execution || execution.ended_at !== null) return undefined;
    const attempt = {
      orgId: execution.org_id,
      workspaceId: execution.workspace_id,
      runId: execution.run_id,
      executionId: execution.id,
    };
    const run = await findRunForEnding(transaction, attempt);
    await closeExecution(transaction, {
      ...attempt,
      ending: 'could_not_start',
      cause: input.cause,
      endedAt: input.now,
      repositoryCommit: null,
      agentReportedVersion: null,
      recordPrefix: null,
      recordParts: sweptParts(
        await partFactsOf(transaction, attempt, run),
        'The run never started, so it saved nothing.',
      ),
      cpus: null,
      memoryBytes: null,
      closedBy: 'claim',
      now: input.now,
    });
    if (execution.current_execution_id !== execution.id) return undefined;
    const disposition = await applyDisposition(transaction, {
      orgId: execution.org_id,
      workspaceId: execution.workspace_id,
      runId: execution.run_id,
      ending: 'could_not_start',
      cause: input.cause,
      endedAt: input.now,
      providerRefusal: null,
      providerRetryAt: null,
      // A build fails the same way every time, so this is its last attempt;
      // a store outage passes, so it has the attempts any run has.
      attempt: execution.attempt,
      maxAttempts: input.passing ? input.maxAttempts : 1,
      staleSignInAttempts: await countStaleSignInAttempts(transaction, attempt),
      staleSignInRenewalBlocked: false,
      capacityRefusalAttempts: await countCapacityRefusalAttempts(
        transaction,
        attempt,
      ),
      fingerprints: await fingerprintsOf(transaction, attempt, {
        cpus: null,
        memoryBytes: null,
        harnessVersion: null,
      }),
      now: input.now,
    });
    return disposition === 'ended' && execution.run_kind !== 'baseline'
      ? attempt
      : undefined;
  });
}

type RunForEnding = Awaited<ReturnType<typeof findRunForEnding>>;

/** What decides which parts of the record the run could have produced. */
async function partFactsOf(
  executor: DatabaseExecutor,
  attempt: FingerprintAttempt,
  run: RunForEnding,
): Promise<PartFacts> {
  return {
    browserSetup: run.browser_setup,
    productStart: run.product_start,
    keyPlacement: run.key_placement,
    startedSignedIn: run.started_signed_in,
    content: run.content === null ? null : readableContent(run.content),
    simulatedUserFiles: await countSimulatedUserFiles(executor, attempt),
  };
}

/** A version whose content doesn't read leaves every part it decides expected. */
function readableContent(content: unknown): WorkflowContent | 'unreadable' {
  try {
    return readWorkflowContent(content);
  } catch (error: unknown) {
    if (!(error instanceof ZodError)) throw error;
    return 'unreadable';
  }
}
