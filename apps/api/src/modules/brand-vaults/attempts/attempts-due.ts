import type {
  AttemptAccess,
  BrandVaultSnapshot,
  SimulationSurface,
  SnapshotSurface,
} from '@agentrail/contracts';
import type {
  BrandAttemptKind,
  BrandAttemptResult,
  DatabaseExecutor,
} from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { AttemptScope } from './attempt-repository.js';
import { usesBrowserSession } from './attempt-repository.js';

/**
 * What discovery runs next: which surfaces are explored and
 * which (job, surface) pairs are attempted. One rule in one place, over the
 * rows as they stand, so sending the same request twice does the work once.
 * The rules are pure; the reads that feed them are below them.
 */

/** The surfaces an explore maps: never the API. */
export const EXPLORED_SURFACES = ['web_app', 'mcp_server', 'cli'] as const;
export type ExploredSurface = (typeof EXPLORED_SURFACES)[number];

/** The surfaces a job is attempted on, each with its own block in the prompt. */
export const ATTEMPTED_SURFACES: ReadonlySet<SimulationSurface> = new Set([
  'api',
  'web_app',
  'website',
  'cli',
  'mcp_server',
]);

/** One ended attempt as the due rules read it. */
export interface EndedAttempt {
  readonly kind: BrandAttemptKind;
  readonly productKey: string | null;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
  readonly startedAt: string;
  readonly result: BrandAttemptResult | null;
  /** Set exactly when the attempt ended as ours. */
  readonly failureCause: string | null;
  readonly notMadeReason: string | null;
  /** The time the product said to try again after, when it said one. */
  readonly waitUntil: string | null;
}

/**
 * An explore of one surface is due when no
 * explore of it ended with a result, its newest ended as ours, its access
 * was stored after its newest explore started, or an Admin started research
 * after its newest explore started. It never repeats by time alone.
 */
export function exploreDue(input: {
  /** This surface's ended explores, newest first. */
  readonly ended: readonly EndedAttempt[];
  readonly accessAt: string | null;
  /** When the newest research run an Admin started began, if any. */
  readonly adminStartedAt: string | null;
}): boolean {
  const [newest] = input.ended;
  if (newest === undefined) return true;
  if (!input.ended.some(({ result }) => result !== null)) return true;
  if (newest.failureCause !== null) return true;
  return (
    after(input.accessAt, newest.startedAt) ||
    after(input.adminStartedAt, newest.startedAt)
  );
}

/**
 * A pair the mix runs is due when: (1) it has no attempt that
 * ended with a result; (2) its newest ended as ours; (3) access was stored
 * after its newest attempt started and that attempt was stopped, or not
 * made for lack of access; (4) its newest was stopped with a wait that has
 * passed; (5) the request regenerates it. A pair that ended done or located
 * is never due again by time alone.
 */
export function pairDue(input: {
  /** This pair's ended attempts, newest first. */
  readonly ended: readonly EndedAttempt[];
  readonly accessAt: string | null;
  readonly regenerate: boolean;
  readonly now: string;
}): boolean {
  if (input.regenerate) return true;
  const [newest] = input.ended;
  if (newest === undefined) return true;
  if (!input.ended.some(({ result }) => result !== null)) return true;
  if (newest.failureCause !== null) return true;
  const lackedAccess =
    newest.result === 'stopped' ||
    (newest.result === 'not_made' &&
      (newest.notMadeReason === 'signed_out' ||
        newest.notMadeReason === 'surface_unreachable'));
  if (lackedAccess && after(input.accessAt, newest.startedAt)) return true;
  return (
    newest.result === 'stopped' &&
    newest.waitUntil !== null &&
    !after(newest.waitUntil, input.now)
  );
}

/** `a` is a time later than `b`; a missing time is never later. */
function after(a: string | null, b: string): boolean {
  return a !== null && Date.parse(a) > Date.parse(b);
}

/** A surface an explore can be opened for, by the line that holds it. */
export interface ExploreTarget {
  /** The line the surface is filed under, or null for the company's own. */
  readonly productKey: string | null;
  readonly surface: ExploredSurface;
  /**
   * An MCP server whose `sign_in` names a method (OAuth, a header, a
   * variable): with no stored connection, the explorer signs in as our saved
   * login. A server with none, or `none`, needs no sign-in.
   */
  readonly signsIn?: boolean;
}

/**
 * Every web app, MCP server and CLI the record holds, once each, under the
 * line that files it or under the company (null), the way the explore task
 * reads it back. An MCP server that runs locally gets none: the attempt's
 * shape takes a remote URL only (parent's ruling, 2026-11-21). A CLI with no
 * install command anywhere on its line has nothing to install, and the
 * explore task needs one.
 */
export function exploreTargets(
  snapshot: BrandVaultSnapshot,
): readonly ExploreTarget[] {
  const owners: readonly {
    readonly productKey: string | null;
    readonly owner: BrandVaultSnapshot['company'];
  }[] = [
    ...snapshot.products.map((product) => ({
      productKey: product.key,
      owner: product,
    })),
    { productKey: null, owner: snapshot.company },
  ];
  const seen = new Set<string>();
  const targets: ExploreTarget[] = [];
  for (const { productKey, owner } of owners) {
    for (const surface of owner.surfaces) {
      const kind = exploredKindOf(surface);
      if (kind === undefined) continue;
      const id = `${surface.kind}:${surface.key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (kind === 'mcp_server' && isLocalServer(surface)) continue;
      if (
        kind === 'cli' &&
        ![surface, owner, ...owner.surfaces].some((one) =>
          (one.facts.install_command ?? []).some(
            ({ value }) => value.command.trim() !== '',
          ),
        )
      )
        continue;
      // The explore task reads one surface of a kind per line, the line's
      // first; a second of the same kind on one line is not reachable.
      if (
        targets.some(
          (target) =>
            target.productKey === productKey && target.surface === kind,
        )
      )
        continue;
      targets.push({
        productKey,
        surface: kind,
        ...(kind === 'mcp_server' ? { signsIn: signsIn(surface) } : {}),
      });
    }
  }
  return targets;
}

function exploredKindOf(surface: SnapshotSurface): ExploredSurface | undefined {
  return (EXPLORED_SURFACES as readonly string[]).includes(surface.kind)
    ? (surface.kind as ExploredSurface)
    : undefined;
}

/** The server's stated sign-in names a method other than `none`. */
function signsIn(surface: SnapshotSurface): boolean {
  const [signIn] = surface.facts.sign_in ?? [];
  return signIn !== undefined && signIn.value.method !== 'none';
}

/** The server's stated transport is a local command (stdio). */
function isLocalServer(surface: SnapshotSurface): boolean {
  const [transport] = surface.facts.transport ?? [];
  return transport?.value.kind === 'local';
}

/** One explore to open now. */
export interface DueExplore extends ExploreTarget {
  readonly usesBrowserSession: boolean;
}

/** One pair to attempt now, in the mix's order. */
export interface DuePair {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
  readonly usesBrowserSession: boolean;
}

/** What the due reads need from their neighbours, each scoped to the workspace. */
export interface DueReads {
  readonly database: DatabaseExecutor;
  /** The newest published record; undefined before the first publish. */
  snapshot(scope: AttemptScope): Promise<BrandVaultSnapshot | undefined>;
  /** Access's `attemptAccess`. */
  access(
    scope: AttemptScope,
    productKey: string | null,
    surface: SimulationSurface,
  ): Promise<AttemptAccess>;
  /**
   * Our saved login for a line (or, for null, the company) exists: a CLI
   * job, or an MCP explore that signs in, can be signed in with it.
   */
  hasHandedLogin(
    scope: AttemptScope,
    productKey: string | null,
  ): Promise<boolean>;
  /** The asks piece's `attemptOrderFor`, with no pending jobs. */
  attemptOrder(scope: AttemptScope): Promise<
    readonly {
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly surface: SimulationSurface;
      readonly asks: 'running' | 'held_out';
    }[]
  >;
  readonly now: () => Date;
}

/**
 * The workspace's ended explore and job attempts, newest first, with only
 * the two report fields the rules read.
 */
export async function findEndedAttempts(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<EndedAttempt[]> {
  const rows = await executor
    .selectFrom('brand_attempts')
    .select([
      'kind',
      'product_key',
      'capability_key',
      'surface',
      'started_at',
      'result',
      'failure_cause',
      sql<string | null>`report->'agent'->>'notMadeReason'`.as(
        'not_made_reason',
      ),
      sql<string | null>`report->'agent'->>'waitUntil'`.as('wait_until'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', 'in', ['explore', 'job'])
    .where('ended_at', 'is not', null)
    .orderBy('started_at', 'desc')
    .execute();
  return rows.map((row) => ({
    kind: row.kind,
    productKey: row.product_key,
    capabilityKey: row.capability_key,
    surface: row.surface,
    startedAt: row.started_at.toISOString(),
    result: row.result,
    failureCause: row.failure_cause,
    notMadeReason: row.not_made_reason,
    waitUntil: row.wait_until,
  }));
}

/** When the newest research run an Admin started began (plan section 17 b). */
async function findNewestAdminRunStart(
  executor: DatabaseExecutor,
  scope: AttemptScope,
): Promise<string | null> {
  const row = await executor
    .selectFrom('brand_research_runs')
    .select('started_at')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('trigger', '=', 'admin')
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.started_at.toISOString() ?? null;
}

/**
 * The explores due now, leaving out the surfaces this run already opened.
 * Each is gated per line on its own getting in (`canExplore`): a web app
 * needs its line's signed-in browser, an MCP server that signs in needs a
 * stored connection or our saved login, and a CLI (help only) and a server
 * that needs no sign-in need nothing.
 */
export async function dueExplores(
  reads: DueReads,
  scope: AttemptScope,
  openedThisRun: readonly ExploreTarget[],
): Promise<DueExplore[]> {
  const snapshot = await reads.snapshot(scope);
  if (snapshot === undefined) return [];
  const [ended, adminStartedAt] = await Promise.all([
    findEndedAttempts(reads.database, scope),
    findNewestAdminRunStart(reads.database, scope),
  ]);
  const opened = new Set(openedThisRun.map(targetKey));
  const targets = exploreTargets(snapshot).filter(
    (target) => !opened.has(targetKey(target)),
  );
  const due = await Promise.all(
    targets.map(async (target) => {
      const access = await reads.access(
        scope,
        target.productKey,
        target.surface,
      );
      if (
        !(await canExplore(target, access, () =>
          reads.hasHandedLogin(scope, target.productKey),
        ))
      )
        return undefined;
      const mine = ended.filter(
        (row) =>
          row.kind === 'explore' &&
          row.productKey === target.productKey &&
          row.surface === target.surface,
      );
      return exploreDue({
        ended: mine,
        accessAt: access === 'none' ? null : access.accessAt,
        adminStartedAt,
      })
        ? {
            ...target,
            usesBrowserSession: usesBrowserSession({
              kind: 'explore',
              surface: target.surface,
            }),
          }
        : undefined;
    }),
  );
  return due.filter((one) => one !== undefined);
}

/**
 * Whether a surface can be explored now, gated per line on that line's own
 * getting in: a web app needs its
 * line's signed-in browser; an MCP server that signs in, with no stored
 * connection, needs our saved login for its line; a CLI (help only) and a
 * server that needs no sign-in are never gated.
 */
export async function canExplore(
  target: ExploreTarget,
  access: AttemptAccess,
  hasHandedLogin: () => Promise<boolean>,
): Promise<boolean> {
  if (target.surface === 'web_app')
    return access !== 'none' && access.browserState !== undefined;
  if (target.surface === 'mcp_server' && target.signsIn === true) {
    const connected = access !== 'none' && (access.mcpServers ?? []).length > 0;
    return connected || (await hasHandedLogin());
  }
  return true;
}

function targetKey(target: ExploreTarget): string {
  return `${target.productKey ?? '-'}:${target.surface}`;
}

export function pairKey(pair: {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
}): string {
  return `${pair.productKey}:${pair.capabilityKey}:${pair.surface}`;
}

/**
 * The pairs due now, in the mix's order: the ones it marks running, on a
 * surface a job is attempted on, with access the job task can use, due by
 * the rules, and not already attempted this run unless the run may try it
 * again (`again`, after a stale sign-in was renewed). A request for one job
 * limits them to its own.
 */
export async function duePairs(
  reads: DueReads,
  scope: AttemptScope,
  input: {
    readonly only?: {
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly surface: SimulationSurface;
    };
    readonly regenerate: boolean;
    readonly attemptedThisRun: readonly string[];
    readonly again: readonly string[];
  },
): Promise<DuePair[]> {
  const [order, ended] = await Promise.all([
    reads.attemptOrder(scope),
    findEndedAttempts(reads.database, scope),
  ]);
  const attempted = new Set(input.attemptedThisRun);
  const again = new Set(input.again);
  const now = reads.now().toISOString();
  const wanted = order.filter(
    (pair) =>
      pair.asks === 'running' &&
      ATTEMPTED_SURFACES.has(pair.surface) &&
      (input.only === undefined || pairKey(pair) === pairKey(input.only)) &&
      (!attempted.has(pairKey(pair)) || again.has(pairKey(pair))),
  );
  const due = await Promise.all(
    wanted.map(async (pair) => {
      const access = await reads.access(scope, pair.productKey, pair.surface);
      if (!(await usable(reads, scope, pair, access))) return undefined;
      const mine = ended.filter(
        (row) =>
          row.kind === 'job' &&
          row.productKey === pair.productKey &&
          row.capabilityKey === pair.capabilityKey &&
          row.surface === pair.surface,
      );
      const retry = again.has(pairKey(pair));
      return retry ||
        pairDue({
          ended: mine,
          accessAt: access === 'none' ? null : access.accessAt,
          regenerate: input.regenerate,
          now,
        })
        ? {
            productKey: pair.productKey,
            capabilityKey: pair.capabilityKey,
            surface: pair.surface,
            usesBrowserSession: usesBrowserSession({
              kind: 'job',
              surface: pair.surface,
            }),
          }
        : undefined;
    }),
  );
  return due.filter((one) => one !== undefined);
}

/**
 * The job task's own access rule (`job-task.ts`, `givenAccess`): a CLI is
 * in through a key or the line's login; an MCP server through a configured
 * server; the public website with none, where the record lists one for the
 * line or its company (the task opens its key); any other surface through
 * access that is not `none`.
 */
async function usable(
  reads: DueReads,
  scope: AttemptScope,
  pair: { readonly productKey: string; readonly surface: SimulationSurface },
  access: AttemptAccess,
): Promise<boolean> {
  if (pair.surface === 'cli')
    return access !== 'none' || reads.hasHandedLogin(scope, pair.productKey);
  // The public website needs no access: anyone can open it.
  if (pair.surface === 'website') {
    const snapshot = await reads.snapshot(scope);
    return (
      snapshot !== undefined &&
      [
        ...(snapshot.products.find(({ key }) => key === pair.productKey)
          ?.surfaces ?? []),
        ...snapshot.company.surfaces,
      ].some(({ kind }) => kind === 'website')
    );
  }
  if (access === 'none') return false;
  if (pair.surface === 'mcp_server')
    return (access.mcpServers ?? []).length > 0;
  if (pair.surface === 'web_app') return access.browserState !== undefined;
  return true;
}
