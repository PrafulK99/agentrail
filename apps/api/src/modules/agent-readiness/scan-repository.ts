import type {
  AgentReadinessScans,
  AgentReadinessScanTrigger,
  Database,
  DatabaseExecutor,
  ExpressionBuilder,
  Selectable,
} from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { PageWindow } from '../../domain/page-number.js';
import { InvariantViolationError } from '../../errors/index.js';
import type {
  ScanLifecycleRepository,
  WorkspaceScanRef,
} from './scan-lifecycle.js';

export type ScanRow = Selectable<AgentReadinessScans>;

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

interface ScanScope extends Scope {
  readonly scanId: string;
}

const ACTIVE = ['waiting', 'running', 'scoring'] as const;

/**
 * A new waiting scan, or nothing when the workspace already has an active
 * one: the partial unique index decides, so two callers at once cannot both
 * start one.
 */
export function insertScan(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly trigger: AgentReadinessScanTrigger;
    readonly requestedBy: string | null;
    readonly now: Date;
  },
): Promise<ScanRow | undefined> {
  return executor
    .insertInto('agent_readiness_scans')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      state: 'waiting',
      trigger: input.trigger,
      requested_by: input.requestedBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id'])
        .where('state', 'in', ACTIVE)
        .doNothing(),
    )
    .returningAll()
    .executeTakeFirst();
}

/** The workspace's active scan, locked so it cannot move while it is decided on. */
export function lockActiveScan(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<ScanRow | undefined> {
  return executor
    .selectFrom('agent_readiness_scans')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('state', 'in', ACTIVE)
    .forUpdate()
    .executeTakeFirst();
}

/** Ends one running scan the API has given up on. */
export async function endSilentScan(
  executor: DatabaseExecutor,
  input: ScanScope & { readonly cause: string; readonly now: Date },
): Promise<void> {
  await executor
    .updateTable('agent_readiness_scans')
    .set({
      state: 'ended',
      ending: 'interrupted',
      ending_cause: input.cause,
      ended_at: input.now,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.scanId)
    .where('state', '=', 'running')
    .execute();
}

/**
 * A scheduled scan for every workspace that is due, across tenants, in one
 * statement. Due: an undeleted workspace in an active organization, readiness
 * on (no settings row means on), scanned before, and no scan -- deleted ones
 * included -- started within its interval. A workspace never scanned is not
 * due: its first scan is a member's "Scan now", and the schedule counts from
 * it. The time since the last scan is compared with
 * the interval rather than days added to a timestamp, so no interval is too
 * large. A workspace with an active scan is skipped by the unique index.
 */
export async function queueDueScans(
  executor: DatabaseExecutor,
  input: { readonly defaultIntervalDays: number; readonly now: Date },
): Promise<number> {
  const queued = await sql<{ id: string }>`
    insert into agent_readiness_scans
      (org_id, workspace_id, state, trigger, created_at, updated_at)
    select w.org_id, w.id, 'waiting', 'scheduled', ${input.now}, ${input.now}
    from workspaces w
    join organizations o on o.id = w.org_id
    left join agent_readiness_settings s
      on s.org_id = w.org_id and s.workspace_id = w.id
    where w.deleted_at is null
      and o.status = 'active'
      and (s.enabled is null or s.enabled)
      and exists (
        select 1 from agent_readiness_scans e
        where e.org_id = w.org_id and e.workspace_id = w.id
      )
      and not exists (
        select 1 from agent_readiness_scans a
        where a.org_id = w.org_id and a.workspace_id = w.id
          and ${input.now}::timestamptz - a.created_at
            < make_interval(days => coalesce(s.interval_days, ${input.defaultIntervalDays}::integer))
      )
    on conflict (org_id, workspace_id)
      where state in ('waiting', 'running', 'scoring')
      do nothing
    returning id
  `.execute(executor);
  return queued.rows.length;
}

function refOf(row: {
  readonly id: string;
  readonly org_id: string;
  readonly workspace_id: string;
}): WorkspaceScanRef {
  return {
    owner: 'workspace',
    orgId: row.org_id,
    workspaceId: row.workspace_id,
    scanId: row.id,
  };
}

/**
 * The scan's workspace is undeleted and its organization active. The claim
 * hands out only such scans, and scoring asks its models only for them, so
 * a scan reported after its organization was disabled is never scored.
 */
function inLiveWorkspace(
  eb: ExpressionBuilder<Database, 'agent_readiness_scans'>,
) {
  return eb.exists(
    eb
      .selectFrom('workspaces')
      .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
      .select(sql`1`.as('present'))
      .whereRef('workspaces.org_id', '=', 'agent_readiness_scans.org_id')
      .whereRef('workspaces.id', '=', 'agent_readiness_scans.workspace_id')
      .where('workspaces.deleted_at', 'is', null)
      .where('organizations.status', '=', 'active'),
  );
}

/**
 * The workspace scans a worker can claim: waiting, in an undeleted workspace
 * of an active organization with readiness not turned off. The one definition
 * the claim and the work count take. The workspace, organization and settings
 * are checked through `exists`, so a claim locks only the scan rows.
 */
export function claimableWorkspaceScans(
  eb: ExpressionBuilder<Database, 'agent_readiness_scans'>,
) {
  return eb.and([
    eb('agent_readiness_scans.state', '=', 'waiting'),
    inLiveWorkspace(eb),
    eb.not(
      eb.exists(
        eb
          .selectFrom('agent_readiness_settings')
          .select(sql`1`.as('off'))
          .whereRef(
            'agent_readiness_settings.org_id',
            '=',
            'agent_readiness_scans.org_id',
          )
          .whereRef(
            'agent_readiness_settings.workspace_id',
            '=',
            'agent_readiness_scans.workspace_id',
          )
          .where('agent_readiness_settings.enabled', '=', false),
      ),
    ),
  ]);
}

/**
 * The workspace scans a worker would hold a slot for now: each one waiting
 * that a claim would hand out, and each one running. Across every workspace,
 * like the claim it counts for: it reads no scan's contents, only how many.
 */
export function countWorkspaceScanWork(executor: DatabaseExecutor) {
  return executor
    .selectFrom('agent_readiness_scans')
    .select([
      sql<number>`count(*) filter (where state = 'waiting')::int`.as('waiting'),
      sql<number>`count(*) filter (where state = 'running')::int`.as('running'),
      sql<Date | null>`min(created_at) filter (where state = 'waiting')`.as(
        'oldest',
      ),
    ])
    .where((eb) =>
      eb.or([
        claimableWorkspaceScans(eb),
        eb('agent_readiness_scans.state', '=', 'running'),
      ]),
    )
    .executeTakeFirstOrThrow();
}

/**
 * Holds one claim key until the transaction ends, so a claim sent again with
 * the key of one still open waits for it, then finds what it took, instead of
 * claiming beside it. Nobody else waits on it.
 */
export async function lockClaimKey(
  tx: DatabaseExecutor,
  claimKey: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`readiness-claim:${claimKey}`}, 0))`.execute(
    tx,
  );
}

/**
 * A workspace's scans through their lifecycle. Every read across tenants --
 * the claim, a report's lookup by id, the silent-scan sweep -- is the work
 * distribution shape `agentrail/packages/db/AGENTS.md` describes; every write after a
 * lookup takes both scope predicates from the row.
 */
export const workspaceScanLifecycle: ScanLifecycleRepository<WorkspaceScanRef> =
  {
    /**
     * A scan is handed out only while its workspace is undeleted, its
     * organization active and readiness on; one left waiting while readiness
     * is off stays waiting.
     */
    async claimWaiting(executor, limit) {
      const rows = await executor
        .selectFrom('agent_readiness_scans')
        .select(['id', 'org_id', 'workspace_id'])
        .where(claimableWorkspaceScans)
        .orderBy('created_at')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
      return rows.map(refOf);
    },

    /**
     * The workspace's website first, then its saved URLs in the order they
     * were added: two queries however many scans, each by both predicates.
     */
    async surfacesFor(executor, scans) {
      const websites = await executor
        .selectFrom('workspaces')
        .select(['org_id', 'id', 'website_url'])
        .where((eb) =>
          eb.or(
            scans.map((scan) =>
              eb.and([
                eb('org_id', '=', scan.orgId),
                eb('id', '=', scan.workspaceId),
              ]),
            ),
          ),
        )
        .execute();
      const saved = await executor
        .selectFrom('agent_readiness_setting_urls')
        .select(['id', 'org_id', 'workspace_id', 'kind', 'url'])
        .where((eb) =>
          eb.or(
            scans.map((scan) =>
              eb.and([
                eb('org_id', '=', scan.orgId),
                eb('workspace_id', '=', scan.workspaceId),
              ]),
            ),
          ),
        )
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      return new Map(
        scans.map((scan) => {
          const website = websites.find(
            (row) => row.org_id === scan.orgId && row.id === scan.workspaceId,
          );
          if (!website)
            throw new InvariantViolationError(
              `scan ${scan.scanId} was claimed but its workspace has no website row`,
            );
          return [
            scan.scanId,
            [
              {
                surfaceId: 'website',
                kind: 'website' as const,
                url: website.website_url,
                position: 0,
              },
              ...saved
                .filter(
                  (row) =>
                    row.org_id === scan.orgId &&
                    row.workspace_id === scan.workspaceId,
                )
                .map((row, index) => ({
                  surfaceId: row.id,
                  kind: row.kind,
                  url: row.url,
                  position: index + 1,
                })),
            ],
          ];
        }),
      );
    },

    async insertSurfaces(executor, scans) {
      const rows = scans.flatMap(({ ref, surfaces }) =>
        surfaces.map((surface) => ({
          org_id: ref.orgId,
          workspace_id: ref.workspaceId,
          scan_id: ref.scanId,
          surface_id: surface.surfaceId,
          kind: surface.kind,
          url: surface.url,
          position: surface.position,
        })),
      );
      if (rows.length === 0) return;
      await executor
        .insertInto('agent_readiness_scan_surfaces')
        .values(rows)
        .execute();
    },

    /**
     * Every claimed scan goes to running in one statement. `state = 'waiting'`
     * is repeated although the rows are locked: the lock proves nobody else is
     * writing them, not that they were still waiting when read.
     */
    async markRunning(executor, input) {
      if (input.scans.length === 0) return;
      const rows = sql.join(
        input.scans.map(
          (scan) =>
            sql`(${scan.orgId}::uuid, ${scan.workspaceId}::uuid, ${scan.scanId}::uuid)`,
        ),
      );
      await sql`
        update agent_readiness_scans as s
        set state = 'running', worker_id = ${input.workerId},
            claim_key = ${input.claimKey}::uuid,
            budget_seconds = ${input.budgetSeconds}, claimed_at = ${input.now},
            updated_at = ${input.now}
        from (values ${rows}) as v (org_id, workspace_id, id)
        where s.org_id = v.org_id
          and s.workspace_id = v.workspace_id
          and s.id = v.id
          and s.state = 'waiting'
      `.execute(executor);
    },

    /**
     * By the worker's id and the key it minted, both unique to that worker's
     * claim; the surfaces are read with both scope predicates from each row.
     * In the claim's order, so a repeated claim answers as the first one did.
     */
    async claimedWith(executor, input) {
      const scans = await executor
        .selectFrom('agent_readiness_scans')
        .select(['id', 'org_id', 'workspace_id'])
        .where('state', '=', 'running')
        .where('worker_id', '=', input.workerId)
        .where('claim_key', '=', input.claimKey)
        .orderBy('created_at')
        .execute();
      if (scans.length === 0) return [];
      const surfaces = await executor
        .selectFrom('agent_readiness_scan_surfaces')
        .select([
          'org_id',
          'workspace_id',
          'scan_id',
          'surface_id',
          'kind',
          'url',
          'position',
        ])
        .where((eb) =>
          eb.or(
            scans.map((scan) =>
              eb.and([
                eb('org_id', '=', scan.org_id),
                eb('workspace_id', '=', scan.workspace_id),
                eb('scan_id', '=', scan.id),
              ]),
            ),
          ),
        )
        .orderBy('position')
        .execute();
      return scans.map((scan) => ({
        ref: refOf(scan),
        surfaces: surfaces
          .filter(
            (row) =>
              row.org_id === scan.org_id &&
              row.workspace_id === scan.workspace_id &&
              row.scan_id === scan.id,
          )
          .map((row) => ({
            surfaceId: row.surface_id,
            kind: row.kind,
            url: row.url,
            position: row.position,
          })),
      }));
    },

    /**
     * The id is server-minted and only ever held by the worker it was handed
     * to; every write after this re-derives both scope predicates from the
     * row.
     */
    async lockById(executor, scanId) {
      const row = await executor
        .selectFrom('agent_readiness_scans')
        .select(['id', 'org_id', 'workspace_id', 'state', 'reported_at'])
        .where('id', '=', scanId)
        .forUpdate()
        .executeTakeFirst();
      return row
        ? {
            ref: refOf(row),
            state: row.state,
            reportedAt: row.reported_at,
            visitor: false,
          }
        : undefined;
    },

    /** A finished scan goes on to be scored; any other ending ends it. */
    async recordReport(executor, ref, report) {
      await executor
        .updateTable('agent_readiness_scans')
        .set({
          state: report.ending === 'finished' ? 'scoring' : 'ended',
          ending: report.ending,
          ending_cause: report.cause,
          ended_at: report.endedAt,
          reported_at: report.now,
          coverage: report.coverage,
          collector_image: report.collectorImage,
          collection_version: report.collectionVersion,
          chrome_version: report.chromeVersion,
          updated_at: report.now,
        })

        .where('org_id', '=', ref.orgId)
        .where('workspace_id', '=', ref.workspaceId)
        .where('id', '=', ref.scanId)
        .where('state', '=', 'running')
        .execute();
    },

    async insertEvidence(executor, ref, files) {
      if (files.length === 0) return;
      await executor
        .insertInto('agent_readiness_scan_evidence')
        .values(
          files.map((file) => ({
            org_id: ref.orgId,
            workspace_id: ref.workspaceId,
            scan_id: ref.scanId,
            storage_key: file.key,
            byte_count: file.byteCount,
            sha256: file.sha256,
          })),
        )
        .execute();
    },

    /**
     * Across tenants, in one statement. Elapsed time is compared, so each
     * scan is judged by the budget it was claimed with.
     */
    async endSilent(executor, input) {
      const ended = await sql<{ id: string }>`
        update agent_readiness_scans
        set state = 'ended', ending = 'interrupted', ending_cause = ${input.cause},
            ended_at = ${input.now}, updated_at = ${input.now}
        where state = 'running'
          and ${input.now}::timestamptz - claimed_at
            > make_interval(secs => budget_seconds + ${input.bufferSeconds})
        returning id
      `.execute(executor);
      return ended.rows.map((row) => row.id);
    },

    async stillScoring(executor, input) {
      const rows = await sql<{
        id: string;
        org_id: string;
        workspace_id: string;
      }>`
        select s.id, s.org_id, s.workspace_id
        from agent_readiness_scans s
        where s.state = 'scoring'
          and exists (
            select 1 from workspaces w
            join organizations o on o.id = w.org_id
            where w.org_id = s.org_id and w.id = s.workspace_id
              and w.deleted_at is null and o.status = 'active'
          )
          and ${input.now}::timestamptz - s.reported_at
            > make_interval(secs => ${input.sinceSeconds})
          and (${input.after}::uuid is null or s.id > ${input.after}::uuid)
        order by s.id
        limit ${input.limit}
      `.execute(executor);
      return rows.rows.map((row) => ({
        ref: {
          owner: 'workspace' as const,
          orgId: row.org_id,
          workspaceId: row.workspace_id,
          scanId: row.id,
        },
        visitor: false,
      }));
    },

    async isBeingScored(executor, ref) {
      const row = await executor
        .selectFrom('agent_readiness_scans')
        .select('id')
        .where('org_id', '=', ref.orgId)
        .where('workspace_id', '=', ref.workspaceId)
        .where('id', '=', ref.scanId)
        .where('state', '=', 'scoring')
        .where((eb) => inLiveWorkspace(eb))
        .executeTakeFirst();
      return row !== undefined;
    },

    async recordScore(executor, ref, input) {
      await executor
        .updateTable('agent_readiness_scans')
        .set({
          state: 'ended',
          score: input.score,
          summary: input.summary,
          updated_at: input.now,
        })

        .where('org_id', '=', ref.orgId)
        .where('workspace_id', '=', ref.workspaceId)
        .where('id', '=', ref.scanId)
        .where('state', '=', 'scoring')
        .execute();
    },

    /**
     * The scanned MCP server or MCP App asks for sign-in: the scan ends with
     * no score, saying so.
     */
    async recordSignInRequired(executor, ref, input) {
      await executor
        .updateTable('agent_readiness_scans')
        .set({
          state: 'ended',
          ending: 'sign_in_required',
          ending_cause: input.cause,
          updated_at: input.now,
        })

        .where('org_id', '=', ref.orgId)
        .where('workspace_id', '=', ref.workspaceId)
        .where('id', '=', ref.scanId)
        .where('state', '=', 'scoring')
        .execute();
    },

    /** Scoring broke for good: the scan ends failed, with the cause given. */
    async recordScoringFailure(executor, ref, input) {
      await executor
        .updateTable('agent_readiness_scans')
        .set({
          state: 'ended',
          ending: 'failed',
          ending_cause: input.cause,
          updated_at: input.now,
        })

        .where('org_id', '=', ref.orgId)
        .where('workspace_id', '=', ref.workspaceId)
        .where('id', '=', ref.scanId)
        .where('state', '=', 'scoring')
        .execute();
    },
  };

const READ_COLUMNS = [
  'agent_readiness_scans.id',
  'agent_readiness_scans.state',
  'agent_readiness_scans.ending',
  'agent_readiness_scans.ending_cause',
  'agent_readiness_scans.trigger',
  'agent_readiness_scans.score',
  'agent_readiness_scans.summary',
  'agent_readiness_scans.coverage',
  'agent_readiness_scans.created_at',
  'agent_readiness_scans.claimed_at',
  'agent_readiness_scans.ended_at',
  'agent_readiness_scans.budget_seconds',
] as const;

/** One undeleted scan of the workspace. */
export function findScan(executor: DatabaseExecutor, scan: ScanScope) {
  return executor
    .selectFrom('agent_readiness_scans')
    .select(READ_COLUMNS)
    .where('agent_readiness_scans.org_id', '=', scan.orgId)
    .where('agent_readiness_scans.workspace_id', '=', scan.workspaceId)
    .where('agent_readiness_scans.id', '=', scan.scanId)
    .where('agent_readiness_scans.deleted_at', 'is', null)
    .executeTakeFirst();
}

export type ScanReadRow = NonNullable<Awaited<ReturnType<typeof findScan>>>;

/**
 * The workspace's undeleted scans. A numbered page reads its rows and its
 * count from here, so the two always apply the same filters.
 */
function matchingScans(executor: DatabaseExecutor, input: Scope) {
  return executor
    .selectFrom('agent_readiness_scans')
    .where('agent_readiness_scans.org_id', '=', input.orgId)
    .where('agent_readiness_scans.workspace_id', '=', input.workspaceId)
    .where('agent_readiness_scans.deleted_at', 'is', null);
}

/** Newest first; the id breaks a tie in creation time, so pages never overlap. */
function listedScans(executor: DatabaseExecutor, input: Scope) {
  return matchingScans(executor, input)
    .select(READ_COLUMNS)
    .orderBy('agent_readiness_scans.created_at', 'desc')
    .orderBy('agent_readiness_scans.id', 'desc');
}

/** One numbered page of the workspace's scan history. */
export function listScansByPage(
  executor: DatabaseExecutor,
  input: Scope & PageWindow,
): Promise<ScanReadRow[]> {
  return listedScans(executor, input)
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many undeleted scans the workspace has. */
export async function countScans(executor: DatabaseExecutor, input: Scope) {
  const { total } = await matchingScans(executor, input)
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * The workspace's undeleted scans, newest first, one keyset page: what agents
 * read through `readiness_list_scans`.
 */
export function listScansPage(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
  },
): Promise<ScanReadRow[]> {
  let query = listedScans(executor, input);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb('agent_readiness_scans.created_at', '<', cursor.createdAt),
        eb.and([
          eb('agent_readiness_scans.created_at', '=', cursor.createdAt),
          eb('agent_readiness_scans.id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return query.limit(input.limit).execute();
}

/** The URLs each of these scans was given, in the order it was given them. */
export function findScanSurfaces(
  executor: DatabaseExecutor,
  input: Scope & { readonly scanIds: readonly string[] },
) {
  if (input.scanIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('agent_readiness_scan_surfaces')
    .select(['scan_id', 'surface_id', 'kind', 'url'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('scan_id', 'in', input.scanIds)
    .orderBy('scan_id')
    .orderBy('position')
    .execute();
}
