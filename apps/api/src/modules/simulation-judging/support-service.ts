import { createHash } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import { InvariantViolationError } from '../../errors/index.js';
import { SupportCommandError } from '../auth-sync-operations/support-context.js';
import {
  isQuestionKind,
  JUDGED_KINDS,
  KIND_VERSIONS,
  type JudgedKind,
  type QuestionKind,
} from './catalogue.js';
import type { JudgingBackfillRequested } from './judging-events.js';
import {
  countRunsOnOtherVault,
  findJudgingSupportExecution,
  listJudgedWorkspaces,
  listRunsToJudgeAgainEverywhere,
  type StaleKindRow,
} from './support-repository.js';

/**
 * `support:judging`: an operator judges history again, deliberately, after
 * seeing how many runs and model calls it covers. A plan reads and hashes;
 * an apply carries the hash, reads again, refuses if anything moved, sends
 * one backfill per workspace, and records an audit fact either way. A
 * question that failed on our side is also asked again by the daily
 * backstop; any other failed question is asked again only this way.
 */

const earlierKeySchema = z.object({ idempotencyKeyHash: z.string() });

const JUDGING_REQUESTED = 'support.judging_requested';
const JUDGING_REJECTED = 'support.judging_rejected';
const WORKSPACE_RESOURCE = 'workspace';

export interface JudgingSupportCommand {
  /** `vault`: every run judged against another vault version than the workspace's latest, for every kind. */
  readonly what: 'versions' | 'failed' | 'vault';
  readonly workspaceId?: string | undefined;
  readonly kinds?: readonly JudgedKind[] | undefined;
}

export interface JudgingSupportPlan {
  readonly planHash: string;
  readonly workspaces: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly kinds: Readonly<Partial<Record<JudgedKind, number>>>;
    readonly runs: number;
    /** `vault` only: the latest vault version the runs are judged against. */
    readonly vaultVersionId?: string;
    /**
     * Model calls per question, at most, counted from the rows: the final
     * choice once per run, the claimed outcome once per run (asked only when
     * the outcome is not done), the reason against once per product the run
     * mentions (asked only for the workspace's own, named in the final
     * answer and not chosen).
     */
    readonly questionCalls: Readonly<Partial<Record<QuestionKind, number>>>;
  }[];
}

/** Workspaces read per page when planning a vault backfill, as the backfill pages its runs. */
const WORKSPACE_PAGE = 500;

/** How many calls a kind makes for the runs it covers. Code facts make none. */
function callsOf(kind: QuestionKind, row: StaleKindRow): number {
  switch (kind) {
    case 'final_choice':
    case 'claimed_outcome':
      return row.runs;
    case 'reason_against':
      return row.mentioned;
  }
}

export function createJudgingSupportService(deps: {
  readonly database: DatabaseRuntime['db'];
  /**
   * The workspace's latest vault version, through the Brand Vault's reader;
   * absent where the API has no vault reader, so `vault` is refused.
   */
  readonly currentVersionId:
    | ((scope: {
        readonly orgId: string;
        readonly workspaceId: string;
      }) => Promise<string | undefined>)
    | undefined;
  readonly send: (
    events: readonly { id: string; data: JudgingBackfillRequested }[],
  ) => Promise<void>;
  readonly audits?: BulkAuditWriter;
}) {
  const audits = deps.audits ?? auditWriter;

  /**
   * `vault`: each judged workspace's latest version, read one workspace at a
   * time through the Brand Vault's reader (judging reads no vault table),
   * then every stale run counted in one query. A workspace with no version
   * yet has nothing to judge against.
   */
  async function vaultPlan(
    command: JudgingSupportCommand,
  ): Promise<JudgingSupportPlan['workspaces']> {
    const readVersion = deps.currentVersionId;
    if (readVersion === undefined) {
      throw new SupportCommandError(
        'SUPPORT_COMMAND_INVALID',
        'Judging against the latest Brand Vault needs the Brand Vault configured for this API.',
      );
    }
    // A page of workspaces at a time, so the version reads run at most a
    // page at once.
    const rows: Awaited<ReturnType<typeof countRunsOnOtherVault>> = [];
    let after: string | null = null;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- one page after another bounds the fan-out
      const workspaces = await listJudgedWorkspaces(deps.database, {
        workspaceId: command.workspaceId,
        after,
        limit: WORKSPACE_PAGE,
      });
      // eslint-disable-next-line no-await-in-loop -- the page's reads, then the next page
      const versions = await Promise.all(
        workspaces.map(async (row) => {
          const scope = { orgId: row.org_id, workspaceId: row.id };
          const versionId = await readVersion(scope);
          return versionId === undefined ? [] : [{ ...scope, versionId }];
        }),
      );
      // eslint-disable-next-line no-await-in-loop -- counted per page
      const counted = await countRunsOnOtherVault(
        deps.database,
        versions.flat(),
      );
      rows.push(...counted);
      const last = workspaces.at(-1);
      if (last === undefined || workspaces.length < WORKSPACE_PAGE) break;
      after = last.id;
    }
    return rows.map((row) => ({
      orgId: row.org_id,
      workspaceId: row.workspace_id,
      kinds: {},
      runs: row.runs,
      vaultVersionId: row.version_id,
      questionCalls: {
        final_choice: row.runs,
        reason_against: row.mentioned,
        claimed_outcome: row.experience_runs,
      },
    }));
  }

  async function plan(
    command: JudgingSupportCommand,
  ): Promise<JudgingSupportPlan> {
    if (command.what === 'vault') {
      const workspaces = await vaultPlan(command);
      return {
        planHash: createHash('sha256')
          .update(JSON.stringify({ command, workspaces }))
          .digest('hex'),
        workspaces,
      };
    }
    const what = command.what;
    const rows = await listRunsToJudgeAgainEverywhere(deps.database, {
      reason: what,
      versions: KIND_VERSIONS,
      kinds: command.kinds ?? JUDGED_KINDS,
      workspaceId: command.workspaceId,
    });
    const byWorkspace = new Map<
      string,
      {
        orgId: string;
        workspaceId: string;
        runs: number;
        kinds: StaleKindRow[];
      }
    >();
    for (const row of rows) {
      const key = `${row.org_id}/${row.workspace_id}`;
      const group = byWorkspace.get(key) ?? {
        orgId: row.org_id,
        workspaceId: row.workspace_id,
        runs: row.workspace_runs,
        kinds: [],
      };
      group.kinds.push(row);
      byWorkspace.set(key, group);
    }
    const workspaces = [...byWorkspace.values()].map(
      ({ orgId, workspaceId, runs, kinds }) => {
        const questionCalls: Partial<Record<QuestionKind, number>> = {};
        for (const row of kinds) {
          if (!isQuestionKind(row.kind)) continue;
          questionCalls[row.kind] =
            (questionCalls[row.kind] ?? 0) + callsOf(row.kind, row);
        }
        return {
          orgId,
          workspaceId,
          kinds: Object.fromEntries(kinds.map((row) => [row.kind, row.runs])),
          runs,
          questionCalls,
        };
      },
    );
    return {
      planHash: createHash('sha256')
        .update(JSON.stringify({ command, workspaces }))
        .digest('hex'),
      workspaces,
    };
  }

  return {
    plan,

    async apply(input: {
      readonly command: JudgingSupportCommand;
      readonly planHash: string;
      readonly operatorRef: string;
      readonly executionId: string;
      readonly idempotencyKey: string;
    }) {
      const keyHash = createHash('sha256')
        .update(input.idempotencyKey)
        .digest('hex');
      const attribution = {
        caller: { type: 'support' as const, ref: input.operatorRef },
        authorityUserId: null,
        authenticationMode: 'system' as const,
      };
      const earlier = await findJudgingSupportExecution(deps.database, input);
      if (earlier !== undefined) {
        const recorded = earlierKeySchema.safeParse(earlier.metadata);
        if (!recorded.success || recorded.data.idempotencyKeyHash !== keyHash) {
          throw new SupportCommandError(
            'SUPPORT_EVIDENCE_STALE',
            'This execution id was already used for a different change. Use a new execution id.',
          );
        }
        // The same apply again: it already ran.
        return { kind: 'replayed' as const };
      }

      const current = await plan(input.command);
      if (current.planHash !== input.planHash) {
        await deps.database.transaction().execute((transaction) =>
          audits.append(transaction, {
            orgId: null,
            attribution,
            action: JUDGING_REJECTED,
            resourceType: WORKSPACE_RESOURCE,
            ...(input.command.workspaceId === undefined
              ? { resourceRef: 'every-workspace' }
              : { resourceId: input.command.workspaceId }),
            metadata: {
              executionId: input.executionId,
              planHash: input.planHash,
              idempotencyKeyHash: keyHash,
            },
            correlationId: null,
          }),
        );
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          'What this plan covers changed after it was reviewed. Run plan again, then apply it.',
        );
      }

      await deps.send(
        current.workspaces.map((workspace) => ({
          id: `judging-${keyHash.slice(0, 16)}-${workspace.workspaceId}`,
          data: backfillOf(input.command, workspace),
        })),
      );
      await deps.database.transaction().execute((transaction) =>
        audits.appendMany(
          transaction,
          current.workspaces.map((workspace) => ({
            orgId: workspace.orgId,
            attribution,
            action: JUDGING_REQUESTED,
            resourceType: WORKSPACE_RESOURCE,
            resourceId: workspace.workspaceId,
            metadata: {
              executionId: input.executionId,
              planHash: input.planHash,
              idempotencyKeyHash: keyHash,
              what: input.command.what,
              runs: workspace.runs,
            },
            correlationId: null,
          })),
        ),
      );
      return { kind: 'sent' as const, workspaces: current.workspaces.length };
    },
  };
}

/** The backfill a planned workspace is sent: a `vault` one names the version its plan read. */
function backfillOf(
  command: JudgingSupportCommand,
  workspace: JudgingSupportPlan['workspaces'][number],
): JudgingBackfillRequested {
  const scope = {
    schemaVersion: 1 as const,
    orgId: workspace.orgId,
    workspaceId: workspace.workspaceId,
  };
  if (command.what === 'vault') {
    if (workspace.vaultVersionId === undefined) {
      throw new InvariantViolationError(
        'a vault plan named a workspace without the vault version it read',
      );
    }
    return {
      ...scope,
      reason: 'vault',
      vaultVersionId: workspace.vaultVersionId,
    };
  }
  return {
    ...scope,
    reason: command.what,
    ...(command.kinds === undefined ? {} : { kinds: [...command.kinds] }),
  };
}

export type JudgingSupportService = ReturnType<
  typeof createJudgingSupportService
>;
