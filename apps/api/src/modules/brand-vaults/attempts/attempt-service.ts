import { isDeepStrictEqual } from 'node:util';
import type {
  BlobBackendError,
  BlobBody,
  BlobStore,
} from '@agentrail/blob-storage';
import {
  BRAND_ATTEMPT_RESULTS,
  attemptAgentReportSchemas,
  attemptModelUsageSchema,
  attemptReportEnvelope,
  checkAttemptReport,
  type AttemptRecorderInput,
  type BrandAttemptKind,
} from '@agentrail/contracts';
import type { DatabaseRuntime, Json, SimulationSurface } from '@agentrail/db';
import { mintAttemptToken } from '@agentrail/simulation-tokens';
import { NonRetriableError } from 'inngest';
import { z } from 'zod';

import { InvariantViolationError } from '../../../errors/index.js';
import { recordAgentModelTotals } from '../../model-spend/index.js';
import { agentModelCosts } from './agent-model-costs.js';
import { spendFor } from '../../../ports/model-spend.js';
import type { BrandDiscoveryRole } from '../../../plugins/config.js';
import type { AgentModelAccess } from '../../../adapters/models/router.js';
import {
  DiscoverySandboxBusyError,
  DiscoverySandboxStartError,
  type DiscoverySandboxes,
} from '../../../ports/discovery-sandbox.js';
import {
  attemptReportedEvent,
  type AttemptReportedEvent,
  type AttemptRequested,
} from './attempt-events.js';
import {
  isRecordName,
  isStorageRefusal,
  readRecordText,
  recordPrefixOf,
  storageRefusedCause,
  storeRecordFile,
} from './attempt-record-store.js';
import {
  claimAttemptRun,
  endAttempt,
  endGoneAttempts,
  endOverdueAttempts,
  endOverdueAttemptsOfEveryWorkspace,
  findAttempt,
  findHoldingAttempt,
  findOwnedUnendedAttempts,
  insertAttempt,
  lockAttemptsOfWorkspace,
  markAttemptStarted,
  type AttemptEnding,
  type AttemptRow,
  type AttemptScope,
  type OverdueAttempt,
  type OverdueRule,
  type OwnedRow,
} from './attempt-repository.js';
import type { AttemptKindEntry, AttemptKinds } from './attempt-tasks.js';

/** Why an attempt ended as ours: our own sentences. */
export const ATTEMPT_CAUSES = {
  overdue: 'The sandbox stopped without reporting an end.',
  notStarted: "The attempt's sandbox could not be started.",
  noReport: 'The agent ended without reporting.',
  incomplete: "The attempt's record is incomplete.",
  // The recorder runs the same check before it sends a report, so only a
  // record or image that does not match gets here (parent's ruling
  // 2026-11-20): ours, shown on the operators' list, never to a customer.
  reportMismatch: "The attempt's report cites events its record does not hold.",
  // The recorder sends its report once, after the sandbox's work is done:
  // one the API cannot read ends the attempt now, not at its time limit.
  reportRefused: "The attempt's report was refused.",
  cancelled: 'The attempt was cancelled.',
  functionFailed: "The attempt's function failed.",
  // Inngest says the run that owns the row has ended or does not exist,
  // and nothing ended the row (the gone-runs sweep).
  functionGone: "The attempt's function stopped without ending it.",
} as const;

/**
 * One vCPU and its 2 GB: Xvfb, Chromium and ffmpeg ran whole at 1 vCPU in
 * Vercel's microVM, with about 1 GB free on mailer.example (image spike,
 * 2026-11-20).
 */
const ATTEMPT_VCPUS = 1;

/** The record's text files the report check reads, by the name a citation uses. */
const CITED_FILES = {
  stream: 'stream.jsonl',
  network: 'network.jsonl',
  pages: 'browser/pages.jsonl',
  cdp: 'browser/cdp-commands.jsonl',
} as const;

/**
 * The role's route names a provider whose key is not set, or one the
 * discovery image has no agent for: a setting only a person can fix. Thrown
 * from the start step, so the function fails and its failure handler ends
 * the attempt.
 */
export class AttemptModelNotSetError extends NonRetriableError {
  override readonly name = 'AttemptModelNotSetError';
}

/** Sends `attempt.reported` after the transaction that ended the row commits. */
export interface AttemptReportedPublisher {
  publish(event: AttemptReportedEvent): Promise<void>;
}

type OpenOutcome =
  | { readonly kind: 'opened'; readonly attemptId: string }
  /** An unended attempt holds this one back: wait for its `attempt.reported`, then ask again. */
  | { readonly kind: 'held'; readonly by: string };

type StartOutcome =
  /** Running: started now, or by an earlier try of this start. */
  | { readonly kind: 'started'; readonly timeLimitMs: number }
  /** Vercel asked to wait; the row is untouched. */
  | { readonly kind: 'busy'; readonly retryAt: string | null }
  /**
   * Vercel refused the start for good: the attempt never ran. Not ended
   * yet: the caller reports the error, ends the attempt with
   * `ATTEMPT_CAUSES.notStarted`, and stops the sandbox, which may exist half
   * made, each in a step of its own.
   */
  | { readonly kind: 'not_started'; readonly error: DiscoverySandboxStartError }
  /** Ended already (cancelled, say): nothing to start. */
  | { readonly kind: 'ended' };

type RecordFileOutcome =
  | { readonly kind: 'stored' | 'ended' | 'conflict' | 'bad_name' }
  /**
   * Storage refused the file for good (`isStorageRefusal`): the attempt has
   * ended as ours, and takes nothing more. The caller reports the error.
   */
  | { readonly kind: 'storage_refused'; readonly error: BlobBackendError };

type ReportOutcome =
  | { readonly kind: 'stored' }
  /** The same report arrived again: nothing rewritten. */
  | { readonly kind: 'same' }
  /** The attempt has ended with something else. */
  | { readonly kind: 'ended' }
  /** Not the kind's report shape: what was wrong. */
  | { readonly kind: 'invalid'; readonly problems: string }
  /** Ended as ours: the API's check found what the recorder's did not. */
  | { readonly kind: 'mismatch'; readonly problems: readonly string[] }
  /** Ended as ours: storage refused to give back the record it holds. */
  | { readonly kind: 'storage_refused'; readonly error: BlobBackendError };

/** A usage the recorder sent: recorded, or not its shape and why. */
export type UsageOutcome =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'invalid'; readonly problems: string };

export interface AttemptService {
  open(
    scope: AttemptScope,
    attempt: {
      readonly kind: BrandAttemptKind;
      readonly role: BrandDiscoveryRole;
      readonly productKey: string | null;
      readonly capabilityKey: string | null;
      readonly surface: SimulationSurface | null;
    },
    /**
     * The opener's Inngest run: the row's owner until the attempt's own run
     * claims it. Null when no run opens it (the operators' command): the
     * gone-runs sweep then leaves the row alone.
     */
    inngestRunId: string | null,
  ): Promise<OpenOutcome>;
  /**
   * The attempt's own Inngest run takes the row over from its opener, so
   * the gone-runs sweep asks about the run that ends it.
   */
  claimRun(
    scope: AttemptScope,
    attemptId: string,
    inngestRunId: string,
  ): Promise<void>;
  /** Every workspace's unended attempts with an owning run, opened or started before `startedBefore`. */
  ownedUnended(startedBefore: Date): Promise<readonly OwnedRow[]>;
  /**
   * The gone-runs sweep's ending, in one write: each attempt ends with
   * `ATTEMPT_CAUSES.functionGone` only while the run the sweep read still
   * owns it. Answers the rows this call ended. Nothing is announced or
   * stopped here; the caller does both, in a step of its own.
   */
  endGone(rows: readonly OwnedRow[]): Promise<OwnedRow[]>;
  /** `request`: the invoke that asked for it, handed to the kind's task. */
  start(
    scope: AttemptScope,
    attemptId: string,
    request?: AttemptRequested,
  ): Promise<StartOutcome>;
  storeRecordFile(
    scope: AttemptScope,
    attemptId: string,
    file: {
      readonly name: string;
      readonly body: BlobBody;
      readonly sha256: string;
      readonly byteCount: bigint;
      readonly mediaType: string;
    },
  ): Promise<RecordFileOutcome>;
  report(
    scope: AttemptScope,
    attemptId: string,
    body: unknown,
  ): Promise<ReportOutcome>;
  /**
   * What the attempt's agent spent, per model (`model_spend`), whether or
   * not the attempt has ended: the money was spent either way. A model sent
   * again is recorded once.
   */
  recordUsage(
    scope: AttemptScope,
    attemptId: string,
    body: unknown,
  ): Promise<UsageOutcome>;
  /**
   * After the function's wait: an attempt still unended never reported, and
   * ends as overdue.
   */
  settle(
    scope: AttemptScope,
    attemptId: string,
  ): Promise<'reported' | 'overdue'>;
  /** Ends an unended attempt as ours with `cause`; answers whether it did. */
  end(scope: AttemptScope, attemptId: string, cause: string): Promise<boolean>;
  /**
   * The sweep: ends every workspace's started attempts past their deadline
   * as overdue, by the rule `open` applies to its own workspace, and answers
   * them. Nothing is announced or stopped here; the caller does both.
   */
  endOverdueOfEveryWorkspace(): Promise<readonly OverdueAttempt[]>;
  /** Wakes whoever waits on the attempt (`attempt.reported`); a second wake-up costs nothing. */
  announce(scope: AttemptScope, attemptId: string): Promise<void>;
  /** Stops the attempt's sandbox; one already gone is left as it is. */
  stop(attemptId: string): Promise<void>;
  /** The attempt's row, as the validation command polls it. */
  find(scope: AttemptScope, attemptId: string): Promise<AttemptRow>;
  /** Signs and checks attempt tokens on the sandbox's routes. */
  readonly tokenSecret: string;
}

export function createAttemptService(deps: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly database: DatabaseRuntime['db'];
  /** The simulations' record store, where judging reads records. */
  readonly store: BlobStore;
  readonly sandboxes: DiscoverySandboxes;
  readonly kinds: AttemptKinds;
  readonly models: {
    agentAccessFor(
      route: string,
    ): AgentModelAccess | { readonly notSet: string };
  };
  readonly publisher: AttemptReportedPublisher;
  readonly settings: {
    readonly tokenSecret: string;
    /** This API's origin, as the sandbox reaches it. */
    readonly publicUrl: string;
    readonly marginSeconds: number;
    readonly routes: Readonly<Record<BrandDiscoveryRole, string>>;
  };
  readonly now?: () => Date;
}): AttemptService {
  const now = deps.now ?? (() => new Date());
  const marginMs = deps.settings.marginSeconds * 1000;

  const entryOf = (
    kind: BrandAttemptKind,
  ): AttemptKindEntry<BrandAttemptKind> => {
    const entry: AttemptKindEntry<BrandAttemptKind> | undefined =
      deps.kinds[kind];
    if (entry === undefined)
      throw new InvariantViolationError(
        `brand discovery has no task for attempts of kind ${kind}`,
      );
    return entry;
  };

  const rowOf = async (scope: AttemptScope, attemptId: string) => {
    const row = await findAttempt(deps.database, scope, attemptId);
    // Every caller holds an id this API minted for this workspace (the
    // token, the invoke), and rows are never deleted.
    if (row === undefined)
      throw new InvariantViolationError(
        `attempt ${attemptId} is not in its workspace`,
      );
    return row;
  };

  // Every ending wakes whoever waits on this attempt (a caller answered
  // `held`, or the attempt's own function): the row is the truth, the
  // event only a wake-up.
  const announce = (scope: AttemptScope, attemptId: string) =>
    deps.publisher.publish(attemptReportedEvent({ ...scope, attemptId }));

  /** The overdue rule at `at`: per kind, its budget and two margins back. */
  const overdueAt = (at: Date): OverdueRule => ({
    startedBefore: Object.entries(deps.kinds).map(([kind, kindEntry]) => ({
      kind: kind as BrandAttemptKind,
      at: new Date(at.getTime() - kindEntry.timeBudgetMs - 2 * marginMs),
    })),
    cause: ATTEMPT_CAUSES.overdue,
    now: at,
  });

  const end = async (
    scope: AttemptScope,
    attemptId: string,
    cause: string,
  ): Promise<boolean> => {
    const ended = await endAttempt(
      deps.database,
      scope,
      attemptId,
      { kind: 'failure', cause, report: null, recordParts: null },
      now(),
    );
    // Also when an earlier try ended it and its send failed: a second
    // wake-up costs nothing, a lost one leaves a held caller waiting.
    await announce(scope, attemptId);
    return ended;
  };

  /** A report for an attempt that has ended: the same one again, or not. */
  const sameOrEnded = (
    row: AttemptRow,
    report: unknown,
  ): { readonly kind: 'same' } | { readonly kind: 'ended' } =>
    row.report !== null && isDeepStrictEqual(row.report, report)
      ? { kind: 'same' }
      : { kind: 'ended' };

  return {
    tokenSecret: deps.settings.tokenSecret,

    async open(scope, attempt, inngestRunId) {
      // A kind with no task is a caller's mistake, found before any write.
      entryOf(attempt.kind);
      const at = now();
      const { overdue, outcome } = await deps.database
        .transaction()
        .execute(async (tx) => {
          await lockAttemptsOfWorkspace(tx, scope);
          // An attempt whose function is gone ends here, before it can hold
          // this one back; the sweep ends the rest on its clock.
          const overdue = await endOverdueAttempts(tx, scope, overdueAt(at));
          const by = await findHoldingAttempt(tx, scope, attempt);
          if (by !== undefined)
            return { overdue, outcome: { kind: 'held', by } as const };
          const attemptId = await insertAttempt(tx, scope, {
            kind: attempt.kind,
            productKey: attempt.productKey,
            capabilityKey: attempt.capabilityKey,
            surface: attempt.surface,
            model: deps.settings.routes[attempt.role],
            inngestRunId,
            now: at,
          });
          return { overdue, outcome: { kind: 'opened', attemptId } as const };
        });
      await Promise.all(overdue.map((id) => announce(scope, id)));
      return outcome;
    },

    async start(scope, attemptId, request) {
      const row = await rowOf(scope, attemptId);
      if (row.ended_at !== null) return { kind: 'ended' };
      const entry = entryOf(row.kind);
      const timeLimitMs = entry.timeBudgetMs + marginMs;
      // Never a second sandbox: an earlier try of this start started it.
      if (row.record_prefix !== null) return { kind: 'started', timeLimitMs };

      const access = deps.models.agentAccessFor(row.model);
      if ('notSet' in access)
        throw new AttemptModelNotSetError(
          `The attempt's model route ${row.model} needs ${access.notSet}.`,
        );
      const task = await entry.build(row, request);
      const at = now();
      const token = mintAttemptToken({
        secret: deps.settings.tokenSecret,
        attemptId,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        expiresAt: new Date(at.getTime() + timeLimitMs + marginMs),
      });
      const input: AttemptRecorderInput = {
        attemptId,
        kind: row.kind,
        // The setting keeps a trailing slash (`https://api.example.com/`);
        // the recorder appends `/internal/…`, and the firewall's path rule
        // matches only a path that starts with it, so the bare origin.
        apiOrigin: new URL(deps.settings.publicUrl).origin,
        prompt: task.prompt,
        model: access.model,
        modelHost: access.host,
        maxTurns: task.maxTurns,
        timeBudgetMs: entry.timeBudgetMs,
        browser: task.browser,
        productHosts: task.productHosts,
        tools: task.tools,
        secrets: task.secrets,
        ...(task.browserState === undefined
          ? {}
          : { browserState: task.browserState }),
        ...(task.surfaceHosts === undefined
          ? {}
          : { surfaceHosts: task.surfaceHosts }),
        ...(task.docsPaths === undefined ? {} : { docsPaths: task.docsPaths }),
        ...(task.stateSurfaceEntityId === undefined
          ? {}
          : { stateSurfaceEntityId: task.stateSurfaceEntityId }),
        saveBrowserState: task.saveBrowserState,
        environment: task.environment,
        mcpServers: task.mcpServers,
        ...(task.mailWaitMs === undefined
          ? {}
          : { mailWaitMs: task.mailWaitMs }),
        literalFields: entry.literalFields,
        ...(entry.stepsInOrder === undefined
          ? {}
          : { stepsInOrder: entry.stepsInOrder }),
        ...(task.outcomeFiles === undefined
          ? {}
          : { outcomeFiles: task.outcomeFiles }),
      };
      try {
        await deps.sandboxes.start({
          attemptId,
          input,
          timeLimitMs,
          vcpus: ATTEMPT_VCPUS,
          credentialHeaders: [
            {
              host: new URL(deps.settings.publicUrl).host,
              pathPrefix: `/internal/brand-attempts/${attemptId}/`,
              headers: { authorization: `Bearer ${token}` },
            },
            { host: access.host, headers: access.headers },
          ],
        });
      } catch (error) {
        if (error instanceof DiscoverySandboxBusyError)
          return {
            kind: 'busy',
            retryAt: error.retryAt?.toISOString() ?? null,
          };
        if (!(error instanceof DiscoverySandboxStartError)) throw error;
        // Ended by the caller after it has reported the error, so a failed
        // ending never loses Vercel's words.
        return { kind: 'not_started', error };
      }
      // The overdue rule measures from this second stamp, so an attempt that
      // only waited on Vercel is never ended by it.
      const marked = await markAttemptStarted(deps.database, scope, {
        attemptId,
        recordPrefix: recordPrefixOf(attemptId),
        now: now(),
      });
      // Ended while Vercel was starting it (its caller was cancelled, say):
      // the cancel's stop found no sandbox, and nothing after this step
      // runs, so this sandbox is stopped here.
      if (!marked) {
        await deps.sandboxes.stop(attemptId);
        return { kind: 'ended' };
      }
      return { kind: 'started', timeLimitMs };
    },

    async storeRecordFile(scope, attemptId, file) {
      if (!isRecordName(file.name)) return { kind: 'bad_name' };
      const row = await rowOf(scope, attemptId);
      if (row.ended_at !== null) return { kind: 'ended' };
      try {
        return { kind: await storeRecordFile(deps.store, attemptId, file) };
      } catch (error) {
        // The recorder sends a file again on every 5xx until the attempt's
        // time limit, so a refusal no retry can pass ends the attempt now
        // (prod, 2026-11-22: 25 minutes of AccessDenied). Anything else
        // throws as before, and the recorder tries again.
        if (!isStorageRefusal(error)) throw error;
        await end(scope, attemptId, storageRefusedCause(error));
        return { kind: 'storage_refused', error };
      }
    },

    async report(scope, attemptId, body) {
      const row = await rowOf(scope, attemptId);
      const parsed = attemptReportEnvelope(
        attemptAgentReportSchemas[row.kind],
      ).safeParse(body);
      if (!parsed.success) {
        if (row.ended_at === null)
          await end(scope, attemptId, ATTEMPT_CAUSES.reportRefused);
        return { kind: 'invalid', problems: z.prettifyError(parsed.error) };
      }
      const report = parsed.data;
      if (row.ended_at !== null) {
        const answer = sameOrEnded(row, report);
        // A retried report whose first send of the wake-up failed.
        if (answer.kind === 'same') await announce(scope, attemptId);
        return answer;
      }
      const entry = entryOf(row.kind);
      const stored = report as unknown as Json;
      const recordParts = report.recordParts as unknown as Json;
      const failure = (cause: string): AttemptEnding => ({
        kind: 'failure',
        cause,
        report: stored,
        recordParts,
      });

      // The order of RR 4.5's table. A record with holes proves nothing, and
      // when the proxy dies the recorder stops the agent before it reports, so an incomplete record is named before a missing report.
      let ending: AttemptEnding;
      let mismatch: readonly string[] | undefined;
      /**
       * The record's page and network logs and the product's hosts, for the
       * kind's own check, read here so the check reads nothing inside the
       * transaction.
       */
      let recordText: {
        pages: string;
        network: string;
        productHosts: readonly string[];
      } = { pages: '', network: '', productHosts: [] };
      const { stream, network } = report.recordParts;
      // `interrupted`: the recorder stopped the agent because the proxy
      // stopped under it, so what came after was not recorded: ours.
      if (
        report.ended.by === 'interrupted' ||
        stream.state === 'incomplete' ||
        network.state === 'incomplete'
      )
        ending = failure(ATTEMPT_CAUSES.incomplete);
      else if (report.agent === null) ending = failure(ATTEMPT_CAUSES.noReport);
      else {
        // Read before any transaction: the store is a network call. A read
        // storage refuses for good fails every copy of this report the same
        // way, so it ends the attempt now, as an upload's refusal does.
        let read;
        try {
          read = await Promise.all([
            readRecordText(deps.store, attemptId, CITED_FILES.stream),
            readRecordText(deps.store, attemptId, CITED_FILES.network),
            readRecordText(deps.store, attemptId, CITED_FILES.pages),
            readRecordText(deps.store, attemptId, CITED_FILES.cdp),
            entry.productHostsOf(row),
          ]);
        } catch (error) {
          if (!isStorageRefusal(error)) throw error;
          await end(scope, attemptId, storageRefusedCause(error));
          return { kind: 'storage_refused', error };
        }
        const [streamText, networkText, pagesText, cdpText, productHosts] =
          read;
        // Both parts read complete above, and a complete part has its file:
        // a missing one is a broken record, never an empty log the check
        // would blame on the agent's citations. Pages and the CDP log are
        // absent from an attempt with no browser.
        if (streamText === null || networkText === null)
          throw new InvariantViolationError(
            `An attempt's ${streamText === null ? 'stream' : 'network'} part reads complete, but its file is not stored`,
          );
        recordText = {
          pages: pagesText ?? '',
          network: networkText,
          productHosts,
        };
        const { agentStartedAt, agentEndedAt } = report.ended;
        const check =
          agentStartedAt === null || agentEndedAt === null
            ? {
                ok: false as const,
                problems: ['the report has an agent part, but no agent ran'],
              }
            : checkAttemptReport(
                report.agent,
                {
                  stream: streamText,
                  network: networkText,
                  pages: pagesText ?? '',
                  cdp: cdpText ?? '',
                  agentStartedAt,
                  agentEndedAt,
                  productHosts,
                  literalFields: entry.literalFields,
                  ...(entry.stepsInOrder === undefined
                    ? {}
                    : { stepsInOrder: entry.stepsInOrder }),
                  ...outcomeFilesFor(entry.outcomeFilesOf?.(row)),
                },
                BRAND_ATTEMPT_RESULTS,
              );
        if (!check.ok) {
          mismatch = check.problems;
          ending = failure(ATTEMPT_CAUSES.reportMismatch);
        } else
          ending = {
            kind: 'result',
            result: report.agent.result,
            stoppedBy:
              report.agent.result === 'stopped' ? report.agent.stoppedBy : null,
            report: stored,
            recordParts,
          };
      }

      const agent = report.agent;
      const ended = await deps.database.transaction().execute(async (tx) => {
        let final = ending;
        if (final.kind === 'result' && entry.checkReport && agent !== null) {
          const cause = await entry.checkReport(row, agent, tx, {
            mailUnreadable: report.mailUnreadable === true,
            ...recordText,
          });
          if (cause !== null) final = failure(cause);
        }
        return endAttempt(tx, scope, attemptId, final, now());
      });
      // Getting in can delete a stale Agentrail login while checking its
      // account-gone report. Runs held for that login can now be claimed.
      if (
        row.kind === 'getting_in' &&
        agent?.result === 'stopped' &&
        'stoppedReason' in agent &&
        agent.stoppedReason === 'account_gone'
      )
        await deps.wakeRunner?.();
      // A second copy of this report won the race, or the function ended it.
      if (!ended) return sameOrEnded(await rowOf(scope, attemptId), report);
      await announce(scope, attemptId);
      return mismatch === undefined
        ? { kind: 'stored' }
        : { kind: 'mismatch', problems: mismatch };
    },

    async recordUsage(scope, attemptId, body) {
      const parsed = attemptModelUsageSchema.safeParse(body);
      if (!parsed.success)
        return { kind: 'invalid', problems: z.prettifyError(parsed.error) };
      const row = await rowOf(scope, attemptId);
      await recordAgentModelTotals(deps.database, {
        attribution: spendFor.discoveryAttempt(scope, attemptId),
        route: row.model,
        endedAt: new Date(parsed.data.agentEndedAt),
        models: agentModelCosts(parsed.data.modelUsage),
      });
      return { kind: 'recorded' };
    },

    async settle(scope, attemptId) {
      const row = await rowOf(scope, attemptId);
      if (row.ended_at !== null) return 'reported';
      // A report that lands between the read and this write keeps its ending.
      return (await end(scope, attemptId, ATTEMPT_CAUSES.overdue))
        ? 'overdue'
        : 'reported';
    },

    end,

    endOverdueOfEveryWorkspace: () =>
      endOverdueAttemptsOfEveryWorkspace(deps.database, overdueAt(now())),

    async claimRun(scope, attemptId, inngestRunId) {
      // An attempt already ended keeps the run that ended it: nothing to own.
      await claimAttemptRun(deps.database, scope, {
        attemptId,
        inngestRunId,
        now: now(),
      });
    },

    async endGone(rows) {
      const endedIds = new Set(
        await endGoneAttempts(
          deps.database,
          rows,
          ATTEMPT_CAUSES.functionGone,
          now(),
        ),
      );
      // Only an attempt this call ended: one the new owner holds is not
      // the sweep's to announce.
      return rows.filter(({ id }) => endedIds.has(id));
    },

    ownedUnended: (startedBefore) =>
      findOwnedUnendedAttempts(deps.database, startedBefore),

    announce,

    stop: (attemptId) => deps.sandboxes.stop(attemptId),

    find: rowOf,
  };
}

/** The outcome files of the check, absent when the kind leaves any. */
function outcomeFilesFor(files: readonly string[] | undefined): {
  outcomeFiles?: readonly string[];
} {
  return files === undefined ? {} : { outcomeFiles: files };
}
