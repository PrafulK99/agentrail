import {
  simulationGatewayAddress,
  type SdkSetupAssignment,
  type SdkSetupAttemptFailure,
  type SdkSetupClaimResponse,
  type SdkSetupHeartbeat,
  sdkSetupPlanSnapshotSchema,
  type SdkSetupReport,
  sdkSetupReportSchema,
  type SdkSetupRunnerReport,
  type SdkSetupRunnerReportResponse,
  SDK_SETUP_AGENT_REPORT_PATH,
  SDK_SETUP_REPORT_MAX_BYTES,
  type SimulationLeaseResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime, SdkSetupAttemptStatus } from '@agentrail/db';
import {
  mintSimulationRunToken,
  SIMULATION_RUN_TOKEN_MARGIN_SECONDS,
} from '@agentrail/simulation-tokens';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConfigurationError,
  InvariantViolationError,
} from '../../errors/index.js';
import {
  GithubRateLimitedError,
  type GithubSdkSetup,
  IntegrationReadUnavailableError,
} from '../../ports/integration-vendor.js';
import {
  currentCorrelation,
  withCorrelation,
} from '../../observability/correlation.js';
import { providerEnvironmentFor } from '../simulations/provider-credentials.js';
import {
  countRunningInWorkspace,
  extendLease,
  failAttempt,
  findAgentImage,
  findWorkspaceHashKey,
  listClaimCandidates,
  lockAttemptById,
  markAttemptPublishing,
  markAttemptRunning,
  tryLockWorkspaceClaim,
} from './attempt-repository.js';
import {
  type SdkSetupCaps,
  SDK_SETUP_AGENT,
  SDK_SETUP_LEASE_SECONDS,
  SDK_SETUP_PROVIDER,
} from './attempt-settings.js';
import type { SdkSetupSwitch } from './availability.js';
import { ATTEMPT_SENTENCES } from './domain/attempt-sentences.js';
import {
  buildInstructions,
  INSTRUCTION_PACK_HOSTS,
} from './domain/instructions.js';
import type { SdkSetupAttemptEvents } from './events.js';
import type { Scope } from './repository.js';
import { findJsonSecrets } from './secret-scan.js';

/**
 * The setup pool's side of a Cloud attempt: handing one out under a lease, renewing it, and taking its report.
 * Only the claim asks whether setup is available; the heartbeat and the
 * report drain what is in flight. Each finds its attempt by the
 * server-minted id, as an execution is found, and takes both scope ids
 * from the row it read.
 */

export interface SdkSetupRunner {
  /** One queued Cloud attempt a slot may take now, or none. */
  claim(input: { readonly runnerId: string }): Promise<SdkSetupClaimResponse>;
  heartbeat(input: SdkSetupHeartbeat): Promise<SimulationLeaseResponse>;
  report(input: SdkSetupRunnerReport): Promise<SdkSetupRunnerReportResponse>;
}

/** A setup attempt ended before it was handed out, for want of its clone token: for operators. */
export class SdkSetupCloneTokenError extends Error {
  override readonly name = 'SdkSetupCloneTokenError';

  constructor(
    readonly attemptId: string,
    cause: string,
    options?: ErrorOptions,
  ) {
    super(
      `Minting the clone token of SDK setup attempt ${attemptId} failed: ${cause}`,
      options,
    );
  }
}

/** How many queued attempts one claim looks at, oldest first. */
const CANDIDATES = 50;

/** The runner's own endings, each the attempt failure of its name. */
const RUNNER_FAILURES = {
  could_not_start: 'could_not_start',
  clone_failed: 'clone_failed',
  agent_ended: 'agent_ended',
  interrupted: 'interrupted',
} as const satisfies Record<
  Exclude<SdkSetupRunnerReport['ending'], 'finished'>,
  SdkSetupAttemptFailure
>;

/** Endings a later report cannot change: an attempt published or ended. */
const DONE: readonly SdkSetupAttemptStatus[] = [
  'pr_opened',
  'pr_updated',
  'no_changes',
];

export function createSdkSetupRunner(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly setup: SdkSetupSwitch | undefined;
  /** Absent where the GitHub App is not configured: then nothing is claimable. */
  readonly github: GithubSdkSetup | undefined;
  readonly caps: SdkSetupCaps;
  /** The instruction pack the agent's instructions are built with. */
  readonly instructionPackVersion: string;
  /**
   * The API's public origin (`API_PUBLIC_URL`), which the instructions
   * point the SDKs at; absent, an attempt taken cannot be handed out.
   */
  readonly collectorOrigin: string | undefined;
  readonly events: SdkSetupAttemptEvents;
  /** Shared with the credential gateway, which verifies the run tokens this mints. */
  readonly runTokenSecret: string;
  /** Where a container reaches the gateway. */
  readonly gatewayBaseUrl: string;
  /** Logs and reports a failure without changing the outcome it followed. */
  readonly reportFailure: (error: Error) => void;
  readonly now?: () => Date;
}): SdkSetupRunner {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());
  const leaseFrom = (at: Date) =>
    new Date(at.getTime() + SDK_SETUP_LEASE_SECONDS * 1000);
  // Read once, so an address that is neither http nor https stops the API
  // at startup rather than every claim.
  const gateway = simulationGatewayAddress(deps.gatewayBaseUrl);

  /** Takes the oldest queued attempt of a workspace with a free slot. */
  async function take(runnerId: string, organizationIds: string[] | null) {
    return database.transaction().execute(async (trx) => {
      const candidates = await listClaimCandidates(trx, {
        organizationIds,
        runningCap: deps.caps.runningPerWorkspace,
        limit: CANDIDATES,
      });
      // Per workspace: whether this claim holds its lock, and its free slots.
      const room = new Map<string, number>();
      const at = now();
      // One transaction, so one candidate after another on its connection.
      /* eslint-disable no-await-in-loop */
      for (const candidate of candidates) {
        const scope = {
          orgId: candidate.org_id,
          workspaceId: candidate.workspace_id,
        };
        let free = room.get(candidate.workspace_id);
        if (free === undefined) {
          // Another claim holds it: skip the workspace rather than wait, so
          // one busy workspace never holds up the rest of the queue. Held
          // to the commit, so the count below stays true while this claim
          // takes from it.
          free = (await tryLockWorkspaceClaim(trx, candidate.workspace_id))
            ? deps.caps.runningPerWorkspace -
              (await countRunningInWorkspace(trx, scope))
            : 0;
          room.set(candidate.workspace_id, free);
        }
        if (free <= 0) continue;
        const taken = await markAttemptRunning(trx, scope, {
          attemptId: candidate.id,
          runnerId,
          leaseExpiresAt: leaseFrom(at),
          change: buildStatusChange({
            status: 'running',
            changedBy: null,
            now: at,
          }),
        });
        if (taken === undefined) continue;
        return { candidate, scope, taken, at };
      }
      /* eslint-enable no-await-in-loop */
      return undefined;
    });
  }

  async function fail(
    scope: Scope,
    attemptId: string,
    failure: keyof typeof ATTEMPT_SENTENCES,
    from: readonly SdkSetupAttemptStatus[],
  ): Promise<boolean> {
    return failAttempt(database, scope, {
      attemptId,
      from,
      failure,
      sentence: ATTEMPT_SENTENCES[failure],
      now: now(),
    });
  }

  /**
   * Reported under the attempt's own tenant: the claim's request names
   * none, so the report would otherwise carry no organization.
   */
  function reportFor(scope: Scope, error: Error): void {
    withCorrelation(
      {
        ...currentCorrelation(),
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
      },
      () => {
        deps.reportFailure(error);
      },
    );
  }

  /** The clone token, or the ending an attempt takes when GitHub will not give one. */
  async function cloneTokenFor(
    github: GithubSdkSetup,
    attempt: { readonly scope: Scope; readonly attemptId: string },
    installationId: string,
    githubRepositoryId: string,
  ) {
    try {
      const minting = await github.mintCloneToken({
        installationId,
        repositoryId: Number(githubRepositoryId),
      });
      if (minting.kind === 'minted') return minting;
      // A removed app ends the connection; everything else GitHub refuses
      // is its refusal.
      reportFor(
        attempt.scope,
        new SdkSetupCloneTokenError(
          attempt.attemptId,
          `GitHub refused it (${minting.reason}): ${minting.message}`,
        ),
      );
      return {
        kind: 'failed' as const,
        failure:
          minting.reason === 'installation_gone'
            ? ('connection_ended' as const)
            : ('github_refused' as const),
      };
    } catch (error: unknown) {
      if (
        error instanceof IntegrationReadUnavailableError ||
        error instanceof GithubRateLimitedError
      ) {
        reportFor(
          attempt.scope,
          new SdkSetupCloneTokenError(
            attempt.attemptId,
            'GitHub did not answer',
            { cause: error },
          ),
        );
        return { kind: 'failed' as const, failure: 'clone_failed' as const };
      }
      throw error;
    }
  }

  return {
    async claim({ runnerId }) {
      const { setup, github } = deps;
      // Switched off, nothing is claimable, and the wake asks for no job.
      if (setup === undefined || !setup.enabled || github === undefined)
        return { assignment: null };
      // Before anything is taken, so a missing image or origin takes
      // nothing and mints no token.
      const agent = await findAgentImage(database, SDK_SETUP_AGENT);
      if (agent === undefined)
        throw new ConfigurationError(
          `SDK setup runs ${SDK_SETUP_AGENT}, which the catalogue does not have`,
        );
      const { collectorOrigin } = deps;
      if (collectorOrigin === undefined)
        throw new ConfigurationError(
          'SDK setup needs API_PUBLIC_URL, where the instructions point the SDKs',
        );
      const claimed = await take(
        runnerId,
        setup.organizationIds === null ? null : [...setup.organizationIds],
      );
      if (claimed === undefined) return { assignment: null };
      const { candidate, scope, taken, at } = claimed;

      try {
        const minted = await cloneTokenFor(
          github,
          { scope, attemptId: taken.id },
          candidate.installation_id,
          candidate.github_repository_id,
        );
        if (minted.kind === 'failed') {
          await fail(scope, taken.id, minted.failure, ['running']);
          await deps.events.workAvailable();
          return { assignment: null };
        }
        const snapshot = sdkSetupPlanSnapshotSchema.parse(taken.plan_snapshot);
        const timeBudgetSeconds = required(taken.time_budget_seconds);
        // Minted per attempt and worth nothing outside it or after the
        // budget and its margin.
        const credentialExpiresAt = new Date(
          at.getTime() +
            (timeBudgetSeconds + SIMULATION_RUN_TOKEN_MARGIN_SECONDS) * 1000,
        );
        const token = mintSimulationRunToken({
          secret: deps.runTokenSecret,
          executionId: taken.id,
          provider: SDK_SETUP_PROVIDER,
          expiresAt: credentialExpiresAt,
        });
        const environment = providerEnvironmentFor({
          provider: SDK_SETUP_PROVIDER,
          gatewayBaseUrl: deps.gatewayBaseUrl,
          token,
        });
        if (environment === undefined)
          throw new ConfigurationError(
            `SDK setup runs on ${SDK_SETUP_PROVIDER}, which nothing knows how to reach`,
          );
        const assignment: SdkSetupAssignment = {
          attemptId: taken.id,
          clone: {
            url: minted.cloneUrl,
            ref: minted.repository.defaultBranch,
            token: minted.token,
            expiresAt: minted.expiresAt,
            revokeUrl: minted.revokeUrl,
          },
          snapshot,
          instructionPackVersion: deps.instructionPackVersion,
          instructions: buildInstructions({
            mode: 'cloud',
            snapshot,
            collectorOrigin,
            reportPath: SDK_SETUP_AGENT_REPORT_PATH,
          }),
          allowedHosts: [...INSTRUCTION_PACK_HOSTS],
          image: `${agent.image_reference}@${agent.image_digest}`,
          model: required(taken.model),
          timeBudgetSeconds,
          environment: {
            ...environment,
            // Ported from #514 (`d67be476d`): nothing the agent's own
            // telemetry wants is on the allowlist, and its commits are
            // rebuilt on GitHub as the app's, so these only let git commit.
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            GIT_AUTHOR_NAME: 'Agentrail',
            GIT_AUTHOR_EMAIL: 'setup@agentrail.co',
            GIT_COMMITTER_NAME: 'Agentrail',
            GIT_COMMITTER_EMAIL: 'setup@agentrail.co',
          },
          gateway,
          credentialExpiresAt: credentialExpiresAt.toISOString(),
          recordPrefix: `setup-records/${taken.id}/`,
          leaseExpiresAt: leaseFrom(at).toISOString(),
        };
        return { assignment };
      } catch (error: unknown) {
        // Taken but never handed out: no machine runs it, so it ends now
        // rather than waiting for its lease, and the failure goes on.
        await fail(scope, taken.id, 'could_not_start', ['running']);
        await deps.events.workAvailable();
        throw error;
      }
    },

    async heartbeat({ runnerId, attemptId }) {
      const answer = await database.transaction().execute(async (trx) => {
        const attempt = await lockAttemptById(trx, attemptId);
        if (
          attempt === undefined ||
          attempt.status !== 'running' ||
          attempt.runner_id !== runnerId ||
          attempt.org_status !== 'active'
        )
          return { lease: { kind: 'lost' as const }, freed: false };
        const scope = {
          orgId: attempt.org_id,
          workspaceId: attempt.workspace_id,
        };
        const at = now();
        // The connection ended: the attempt ends with it, at once, and its
        // runner stops. Paused still holds it.
        if (attempt.connection_status === 'disconnected') {
          await failAttempt(trx, scope, {
            attemptId: attempt.id,
            from: ['running'],
            failure: 'connection_ended',
            sentence: ATTEMPT_SENTENCES.connection_ended,
            now: at,
          });
          return { lease: { kind: 'lost' as const }, freed: true };
        }
        const leaseExpiresAt = leaseFrom(at);
        const held = await extendLease(trx, scope, {
          attemptId: attempt.id,
          runnerId,
          leaseExpiresAt,
          now: at,
        });
        return {
          lease: held
            ? {
                kind: 'held' as const,
                leaseExpiresAt: leaseExpiresAt.toISOString(),
              }
            : { kind: 'lost' as const },
          freed: false,
        };
      });
      if (answer.freed) await deps.events.workAvailable();
      return answer.lease;
    },

    async report(input) {
      const first = await database.transaction().execute(async (trx) => {
        const attempt = await lockAttemptById(trx, input.attemptId);
        if (attempt === undefined) return { kind: 'lost' as const };
        const scope = {
          orgId: attempt.org_id,
          workspaceId: attempt.workspace_id,
        };
        // Reported already, with the answer lost: the hand-off may be what
        // failed, so it goes again under its own id.
        if (attempt.status === 'publishing')
          return { kind: 'publishing' as const, scope };
        if (DONE.includes(attempt.status)) return { kind: 'replayed' as const };
        // `runner_id` is checked only while it runs (database design §2.1).
        if (
          attempt.status !== 'running' ||
          attempt.runner_id !== input.runnerId
        )
          return { kind: 'lost' as const };
        if (input.ending !== 'finished') {
          await failAttempt(trx, scope, {
            attemptId: attempt.id,
            from: ['running'],
            failure: RUNNER_FAILURES[input.ending],
            sentence: ATTEMPT_SENTENCES[RUNNER_FAILURES[input.ending]],
            now: now(),
          });
          return { kind: 'ended' as const };
        }
        return { kind: 'finished' as const, scope };
      });
      if (first.kind === 'lost' || first.kind === 'replayed')
        return { kind: first.kind };
      if (first.kind === 'publishing') {
        await deps.events.attemptReported({
          schemaVersion: 1,
          ...first.scope,
          attemptId: input.attemptId,
        });
        return { kind: 'replayed' };
      }
      // An ending other than `finished` was recorded in the first read.
      if (first.kind === 'ended' || input.ending !== 'finished') {
        await deps.events.workAvailable();
        return { kind: 'recorded' };
      }

      // Read and scanned with no lock held: the scan reads up to 4 MiB.
      const reading = await readReport(input.report, () =>
        findWorkspaceHashKey(database, first.scope),
      );
      const ended = await database.transaction().execute(async (trx) => {
        const attempt = await lockAttemptById(trx, input.attemptId);
        if (attempt === undefined) return 'lost' as const;
        // A repeat of this report that overlapped the scan took it first:
        // answered as the first read answers a repeat.
        if (attempt.status === 'publishing') return 'resend' as const;
        if (DONE.includes(attempt.status)) return 'replayed' as const;
        if (
          attempt.status !== 'running' ||
          attempt.runner_id !== input.runnerId
        )
          return 'lost' as const;
        if (reading.kind === 'refused') {
          await failAttempt(trx, first.scope, {
            attemptId: attempt.id,
            from: ['running'],
            failure: reading.failure,
            sentence: ATTEMPT_SENTENCES[reading.failure],
            now: now(),
          });
          return 'failed' as const;
        }
        await markAttemptPublishing(trx, first.scope, {
          attemptId: attempt.id,
          runnerId: input.runnerId,
          baseCommit: input.baseCommit,
          report: reading.report,
          now: now(),
        });
        return 'publishing' as const;
      });
      if (ended === 'lost' || ended === 'replayed') return { kind: ended };
      if (ended === 'resend') {
        await deps.events.attemptReported({
          schemaVersion: 1,
          ...first.scope,
          attemptId: input.attemptId,
        });
        return { kind: 'replayed' };
      }
      if (ended === 'publishing')
        await deps.events.attemptReported({
          schemaVersion: 1,
          ...first.scope,
          attemptId: input.attemptId,
        });
      await deps.events.workAvailable();
      return { kind: 'recorded' };
    },
  };
}

type ReportReading =
  | { readonly kind: 'read'; readonly report: SdkSetupReport }
  | {
      readonly kind: 'refused';
      readonly failure: 'no_result' | 'secret_found';
    };

/**
 * The agent's `report.json`: missing, too large or unreadable is
 * `no_result`; a secret in its raw text or in any decoded key or value,
 * escaped or not, is `secret_found`. Scanned before the
 * schema reads it, since the schema drops unknown keys.
 */
async function readReport(
  text: string | null,
  hashKey: () => Promise<string>,
): Promise<ReportReading> {
  if (text === null || Buffer.byteLength(text) > SDK_SETUP_REPORT_MAX_BYTES)
    return { kind: 'refused', failure: 'no_result' };
  const secrets = await findJsonSecrets(text, { hashKey: await hashKey() });
  if (secrets.length > 0) return { kind: 'refused', failure: 'secret_found' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error: unknown) {
    // The agent wrote something that is not JSON: no usable report.
    if (error instanceof SyntaxError)
      return { kind: 'refused', failure: 'no_result' };
    throw error;
  }
  const parsed = sdkSetupReportSchema.safeParse(value);
  return parsed.success
    ? { kind: 'read', report: parsed.data }
    : { kind: 'refused', failure: 'no_result' };
}

/** A Cloud attempt's model and time budget (`sdk_setup_attempts_cloud_check`). */
function required<T>(value: T | null): T {
  if (value === null)
    throw new InvariantViolationError(
      'A Cloud setup attempt is missing its model or time budget',
    );
  return value;
}
