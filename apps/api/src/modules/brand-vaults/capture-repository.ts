import type {
  DB,
  DatabaseExecutor,
  ExpressionBuilder,
  Selectable,
} from '@agentrail/db';
import { sql } from '@agentrail/db';
import type { CaptureRequestUrl, CaptureResult } from '@agentrail/contracts';

import { statementChunks } from './statement-chunks.js';

export type CaptureRow = Selectable<DB['brand_captures']>;
export type CaptureRequestRow = Selectable<DB['brand_capture_requests']>;

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

interface RequestScope extends Scope {
  readonly requestId: string;
}

/** A public document read within this window is reused, not read again. */
const CAPTURE_REUSE_HOURS = 24;

/**
 * Where public documents' bytes live in the readiness evidence bucket, each
 * named by its SHA-256. The readiness worker is handed this prefix and stores
 * under it without building a key of its own.
 */
export const CAPTURE_PREFIX = 'brand/captures/';

/** The key a public document's bytes are stored under. */
export function captureKey(sha256: string): string {
  return CAPTURE_PREFIX + sha256;
}

/**
 * One capture request's time budget, handed to the worker with it: a scan's
 * (agent-readiness `SCAN_BUDGET_SECONDS`), since a capture runs in a scan's
 * slot and container.
 */
export const CAPTURE_BUDGET_SECONDS = 10 * 60;

/**
 * How long past its budget a claimed request may stay silent before the
 * research function ends it: a scan's (agent-readiness
 * `SILENCE_BUFFER_SECONDS`). The worker reports once, after the collector
 * stops and the documents are stored, and pulling the image does not spend
 * the budget.
 */
export const CAPTURE_SILENCE_BUFFER_SECONDS = 30 * 60;

/** Why a silent request ended. */
export const SILENT_CAPTURE_CAUSE = `Reading the public pages stopped answering for ${String(CAPTURE_SILENCE_BUFFER_SECONDS / 60)} minutes after its time ran out, so it was ended.`;

/**
 * The newest read of each public URL within the reuse window, one row per
 * URL that has one, in one query, across workspaces: `brand_captures` is
 * platform data with no tenant (agentrail/packages/db/AGENTS.md). A CLI's `--help`
 * capture is never reused through the window: its address names the
 * release, so a new release is a new address, and only `http(s)://` rows are
 * looked at.
 */
export async function findReusableCaptures(
  executor: DatabaseExecutor,
  input: { readonly urls: readonly string[]; readonly now: Date },
): Promise<CaptureRow[]> {
  if (input.urls.length === 0) return [];
  return executor
    .selectFrom('brand_captures')
    .selectAll()
    .distinctOn('url')
    .where('url', 'in', input.urls)
    .where('url', '~', '^https?://')
    .where(
      'fetched_at',
      '>',
      sql<Date>`${input.now}::timestamptz - make_interval(hours => ${CAPTURE_REUSE_HOURS})`,
    )
    .orderBy('url')
    .orderBy('fetched_at', 'desc')
    .execute();
}

/** One row per public document read; rows are never changed. */
export async function insertCaptures(
  executor: DatabaseExecutor,
  captures: readonly {
    readonly url: string;
    /** Where reading `url` ended, after its redirects. */
    readonly finalUrl: string;
    readonly sha256: string;
    readonly fetchedAt: Date;
    /**
     * The service that read the page when our own collector was refused;
     * absent for our own collector.
     */
    readonly readBy?: 'context_dev' | 'exa';
  }[],
): Promise<CaptureRow[]> {
  if (captures.length === 0) return [];
  const values = captures.map((capture) => ({
    url: capture.url,
    final_url: capture.finalUrl,
    sha256: capture.sha256,
    fetched_at: capture.fetchedAt,
    read_by: capture.readBy ?? null,
  }));
  const rows: CaptureRow[] = [];
  for (const chunk of statementChunks(values)) {
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in order
    const inserted = await executor
      .insertInto('brand_captures')
      .values(chunk)
      .returningAll()
      .execute();
    rows.push(...inserted);
  }
  return rows;
}

/** A waiting request for the readiness worker to claim. */
export function insertCaptureRequest(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly researchRunId: string;
    readonly urls: readonly CaptureRequestUrl[];
    readonly now: Date;
  },
): Promise<CaptureRequestRow> {
  return executor
    .insertInto('brand_capture_requests')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      research_run_id: input.researchRunId,
      state: 'waiting',
      urls: JSON.stringify(input.urls),
      created_at: input.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function findCaptureRequest(
  executor: DatabaseExecutor,
  input: RequestScope,
): Promise<CaptureRequestRow | undefined> {
  return executor
    .selectFrom('brand_capture_requests')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .executeTakeFirst();
}

/**
 * Ends a claimed request that went silent: still running, and claimed more
 * than its budget and the buffer before `now`. Silence counts from the claim:
 * a request still waiting behind scans is not silent, and one that already
 * ended stays as it is; either way nothing is written and false comes back.
 */
export async function endSilentCaptureRequest(
  executor: DatabaseExecutor,
  input: RequestScope & { readonly now: Date },
): Promise<boolean> {
  const ended = await executor
    .updateTable('brand_capture_requests')
    .set({
      state: 'ended',
      failure_cause: SILENT_CAPTURE_CAUSE,
      ended_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .where('state', '=', 'running')
    .where(
      'claimed_at',
      '<',
      sql<Date>`${input.now}::timestamptz - make_interval(secs => ${CAPTURE_BUDGET_SECONDS + CAPTURE_SILENCE_BUFFER_SECONDS})`,
    )
    .executeTakeFirst();
  return ended.numUpdatedRows > 0n;
}

/**
 * A failed run ends its requests still waiting or running, with the run's
 * cause, so the worker never claims one and a late report finds it ended. A
 * waiting one ends without ever having been claimed.
 */
export async function endRunCaptureRequests(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly researchRunId: string;
    readonly cause: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('brand_capture_requests')
    .set({ state: 'ended', failure_cause: input.cause, ended_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('research_run_id', '=', input.researchRunId)
    .where('state', 'in', ['waiting', 'running'])
    .execute();
}

/** `endRunCaptureRequests` for many research runs at once, across workspaces. */
export async function endRunsCaptureRequests(
  executor: DatabaseExecutor,
  input: {
    readonly runs: readonly (Scope & { readonly runId: string })[];
    readonly cause: string;
    readonly now: Date;
  },
): Promise<void> {
  if (input.runs.length === 0) return;
  await executor
    .updateTable('brand_capture_requests')
    .set({ state: 'ended', failure_cause: input.cause, ended_at: input.now })
    // Three array parameters however many runs (see `failResearchRuns`).
    .where(
      sql<boolean>`(org_id, workspace_id, research_run_id) in (select * from unnest(${input.runs.map((run) => run.orgId)}::uuid[], ${input.runs.map((run) => run.workspaceId)}::uuid[], ${input.runs.map((run) => run.runId)}::uuid[]))`,
    )
    .where('state', 'in', ['waiting', 'running'])
    .execute();
}

/**
 * Whether the claim can still hand out the workspace's requests: an
 * undeleted workspace in an active organization, the claim's own predicate.
 * A request of any other workspace stays waiting for ever.
 */
export async function isWorkspaceClaimable(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(sql`1`.as('present'))
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Which machine reads capture requests in this environment
 * (`BRAND_CAPTURE_PATH`): the readiness worker, or one Vercel Sandbox per
 * request.
 */
export type CapturePath = 'worker' | 'sandbox';

/**
 * The capture requests a claim can hand out: waiting, in an undeleted
 * workspace of an active organization, the scan claim's predicate
 * (agentrail/packages/db/AGENTS.md). The one definition the worker's claim, its work
 * count and a sandbox's claim take.
 */
function claimableCaptureRequests(
  eb: ExpressionBuilder<DB, 'brand_capture_requests'>,
) {
  return eb.and([
    eb('brand_capture_requests.state', '=', 'waiting'),
    eb.exists(
      eb
        .selectFrom('workspaces')
        .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
        .select(sql`1`.as('present'))
        .whereRef('workspaces.org_id', '=', 'brand_capture_requests.org_id')
        .whereRef('workspaces.id', '=', 'brand_capture_requests.workspace_id')
        .where('workspaces.deleted_at', 'is', null)
        .where('organizations.status', '=', 'active'),
    ),
  ]);
}

/**
 * The capture requests the readiness worker reads, claimed or claimable:
 * none when sandboxes read them, so a request a sandbox reads is neither
 * handed to a worker nor counted against its slots. There is no column for
 * which path a row is on: just after a flip to `sandbox`, a capture a worker
 * still runs is no longer counted either (accepted; a flip is rare).
 */
function workerCaptureRequests(
  eb: ExpressionBuilder<DB, 'brand_capture_requests'>,
  path: CapturePath,
  include: 'claimable' | 'claimable_or_running',
) {
  if (path === 'sandbox') return eb.lit(false);
  return include === 'claimable'
    ? claimableCaptureRequests(eb)
    : eb.or([
        claimableCaptureRequests(eb),
        eb('brand_capture_requests.state', '=', 'running'),
      ]);
}

/**
 * The capture requests a readiness worker would hold a slot for now: each one
 * waiting that a claim would hand out, and each one running. Across every
 * workspace, like the claim it counts for: it reads only how many.
 */
export function countCaptureRequestWork(
  executor: DatabaseExecutor,
  path: CapturePath,
) {
  return executor
    .selectFrom('brand_capture_requests')
    .select([
      sql<number>`count(*) filter (where state = 'waiting')::int`.as('waiting'),
      sql<number>`count(*) filter (where state = 'running')::int`.as('running'),
      sql<Date | null>`min(created_at) filter (where state = 'waiting')`.as(
        'oldest',
      ),
    ])
    .where((eb) => workerCaptureRequests(eb, path, 'claimable_or_running'))
    .executeTakeFirstOrThrow();
}

/**
 * The oldest waiting requests a worker may take, locked, skipping rows
 * another claim holds, and marked running. Across tenants, under the scan
 * claim's predicate. Only `waiting` is read, so an ended request is never
 * handed out again.
 */
export async function claimWaitingCaptureRequests(
  executor: DatabaseExecutor,
  input: {
    readonly limit: number;
    readonly now: Date;
    readonly path: CapturePath;
    /**
     * The worker's key for this claim, kept on each request it took; null from
     * a worker that sent none.
     */
    readonly claimKey: string | null;
  },
): Promise<Pick<CaptureRequestRow, 'id' | 'urls'>[]> {
  const waiting = await executor
    .selectFrom('brand_capture_requests')
    .select(['id', 'urls'])
    .where((eb) => workerCaptureRequests(eb, input.path, 'claimable'))
    .orderBy('created_at')
    .limit(input.limit)
    .forUpdate()
    .skipLocked()
    .execute();
  if (waiting.length === 0) return [];
  await executor
    .updateTable('brand_capture_requests')
    .set({ state: 'running', claimed_at: input.now, claim_key: input.claimKey })
    .where(
      'id',
      'in',
      waiting.map((row) => row.id),
    )
    .execute();
  return waiting;
}

/**
 * The requests a worker's claim with this key already took and that are
 * still running, in the claim's order. Across tenants by the key alone: the
 * worker minted it for one claim, and a request records no worker id.
 */
export function captureRequestsClaimedWith(
  executor: DatabaseExecutor,
  claimKey: string,
): Promise<Pick<CaptureRequestRow, 'id' | 'urls'>[]> {
  return executor
    .selectFrom('brand_capture_requests')
    .select(['id', 'urls'])
    .where('state', '=', 'running')
    .where('claim_key', '=', claimKey)
    .orderBy('created_at')
    .execute();
}

/**
 * Claims one request for its sandbox under the worker claim's predicate:
 * running, `claimed_at` now, so research's silence rule counts from here.
 * Its urls come back; nothing comes back for a request no claim may take.
 */
export function claimCaptureRequestForSandbox(
  executor: DatabaseExecutor,
  input: RequestScope & { readonly now: Date },
): Promise<Pick<CaptureRequestRow, 'urls'> | undefined> {
  return executor
    .updateTable('brand_capture_requests')
    .set({ state: 'running', claimed_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .where(claimableCaptureRequests)
    .returning('urls')
    .executeTakeFirst();
}

/**
 * Puts a request Vercel asked us to wait on back to waiting, unclaimed: a
 * waiting request is not silent by research's rule, so the wait costs it
 * nothing. One that ended meanwhile stays ended.
 */
export async function returnCaptureRequestToWaiting(
  executor: DatabaseExecutor,
  input: RequestScope,
): Promise<void> {
  await executor
    .updateTable('brand_capture_requests')
    .set({ state: 'waiting', claimed_at: null })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .where('state', '=', 'running')
    .execute();
}

/**
 * Ends a request whose capture function failed before it was read: still
 * waiting (Vercel kept asking us to wait, then the function gave up), with
 * the cause given, so research reads a failed round instead of waiting on it
 * for ever. One already claimed or ended is left as it is.
 */
export async function endWaitingCaptureRequest(
  executor: DatabaseExecutor,
  input: RequestScope & { readonly cause: string; readonly now: Date },
): Promise<boolean> {
  const ended = await executor
    .updateTable('brand_capture_requests')
    .set({ state: 'ended', failure_cause: input.cause, ended_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .where('state', '=', 'waiting')
    .executeTakeFirst();
  return ended.numUpdatedRows > 0n;
}

/**
 * A request by its own server-minted id, locked: the id the worker carries
 * and reports with. Every write after this takes both predicates from the
 * row. A sandbox's report also names the scope its token was minted for,
 * and the row is read within it.
 */
export function lockCaptureRequestById(
  executor: DatabaseExecutor,
  requestId: string,
  scope?: Scope,
): Promise<
  | Pick<
      CaptureRequestRow,
      'id' | 'org_id' | 'workspace_id' | 'state' | 'results'
    >
  | undefined
> {
  let query = executor
    .selectFrom('brand_capture_requests')
    .select(['id', 'org_id', 'workspace_id', 'state', 'results'])
    .where('id', '=', requestId);
  if (scope !== undefined)
    query = query
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId);
  return query.forUpdate().executeTakeFirst();
}

/**
 * Ends a running request with the worker's results, or with its cause when
 * the capture ended for our reason (the collector could not start, broke, or
 * was stopped): research then fails rather than reading the pages as
 * unreadable. An ended request holds one or the other
 * (`brand_capture_requests_outcome_check`); the pages such a capture did read
 * are still stored as captures.
 */
export async function endCaptureRequestWithResults(
  executor: DatabaseExecutor,
  input: RequestScope & {
    readonly results: readonly CaptureResult[];
    readonly failureCause: string | null;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('brand_capture_requests')
    .set({
      state: 'ended',
      ...(input.failureCause === null
        ? { results: JSON.stringify(input.results) }
        : { failure_cause: input.failureCause }),
      ended_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.requestId)
    .where('state', '=', 'running')
    .execute();
}

/**
 * Every capture of these public addresses, oldest first: an edit's baseline
 * and the first later capture whose bytes differ. Platform data with no tenant: public
 * documents only (agentrail/packages/db/AGENTS.md).
 */
export async function findCapturesOf(
  executor: DatabaseExecutor,
  urls: readonly string[],
): Promise<Pick<CaptureRow, 'url' | 'sha256' | 'fetched_at'>[]> {
  if (urls.length === 0) return [];
  // Keyset pages by id (performance.md), then oldest first.
  const all: Pick<CaptureRow, 'id' | 'url' | 'sha256' | 'fetched_at'>[] = [];
  for (;;) {
    const after = all.at(-1)?.id;
    let query = executor
      .selectFrom('brand_captures')
      .select(['id', 'url', 'sha256', 'fetched_at'])
      .where('url', 'in', urls);
    if (after !== undefined) query = query.where('id', '>', after);
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last
    const page = await query.orderBy('id').limit(CAPTURES_PAGE).execute();
    all.push(...page);
    if (page.length < CAPTURES_PAGE) break;
  }
  return all
    .sort(
      (x, y) =>
        x.fetched_at.getTime() - y.fetched_at.getTime() ||
        (x.id < y.id ? -1 : 1),
    )
    .map(({ url, sha256, fetched_at }) => ({ url, sha256, fetched_at }));
}

/** Captures read at once by `findCapturesOf`. */
const CAPTURES_PAGE = 500;
