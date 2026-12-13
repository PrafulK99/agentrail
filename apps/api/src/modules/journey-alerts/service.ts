import type { RawStoreReader } from '../../adapters/raw-store/index.js';
import {
  DEFAULT_JOURNEY_ALERT_PERIOD,
  readWorkflowContent,
  type JourneyAlertAgent,
  type JourneyAlertEmails,
  type JourneyAlertsBadgeResponse,
  type JourneyAlertsReadQuery,
  type JourneyAlertsResponse,
  type JourneyAlertsTableResponse,
  type JourneyAlertStopReadQuery,
  type JourneyAlertStopReadResponse,
  type JourneyAlertStopJourneysQuery,
  type JourneyAlertStopJourneysResponse,
  type JourneyAlertStopParams,
  type JourneyAlertTableRow,
  type WorkflowStep,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type IdentityContext,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampTextCursor,
  encodeTimestampTextCursor,
} from '../../domain/keyset-cursor.js';
import { InvariantViolationError, recordNotFound } from '../../errors/index.js';
import {
  readJobFinishedAgents,
  readOutcomeCounts,
  readSingleStopAgents,
  readStopJourneys,
} from './settled-journeys.js';
import { diagnoseWorkflowCoverage, type WorkflowCoverage } from './coverage.js';
import { outsidePartsOf, stepKeyOf } from './matcher.js';
import { buildOutsideBreakdown } from './outside-reason.js';
import {
  findJobInUse,
  findLiveWorkspace,
  findMemberAlertFields,
  findNumberedStop,
  findStop,
  listJobsInUse,
  listStopIdsStoredAfter,
  listStopVersions,
  markAlertsSeen,
  setJourneyAlertEmails,
  type WorkspaceScope,
} from './repository.js';
import {
  endedWithin,
  formatLastSteps,
  lastFailedRequestOf,
  lineOf,
  readPeriodView,
  replayOf,
  stepsOfJourneys,
} from './view.js';

import { createStopStatusService } from './stop-status-service.js';
import { tableFacets } from './table-view.js';

/**
 * The Alerts page and its settings for members: one period's jobs and stops,
 * one stop's panel, the badge, and each person's email switch.
 */
export interface JourneyAlertsService {
  read(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: JourneyAlertsReadQuery,
  ): Promise<JourneyAlertsResponse | JourneyAlertsTableResponse>;
  /**
   * The sidebar badge: alerts stored since alerts_seen_at that the default
   * period's Open tab lists, so the number is the rows the badge opens on.
   */
  badge(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<JourneyAlertsBadgeResponse>;
  stop(
    context: OrganizationAccessContext,
    params: JourneyAlertStopParams,
    query: JourneyAlertStopReadQuery,
  ): Promise<JourneyAlertStopReadResponse>;
  changeStopStatus: ReturnType<typeof createStopStatusService>;
  /** A page of the journeys that stopped at the stop in the period. */
  stopJourneys(
    context: OrganizationAccessContext,
    params: JourneyAlertStopParams,
    query: JourneyAlertStopJourneysQuery,
  ): Promise<JourneyAlertStopJourneysResponse>;
  markSeen(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<Record<string, never>>;
  setEmails(
    identity: IdentityContext,
    orgId: string,
    input: JourneyAlertEmails,
  ): Promise<JourneyAlertEmails>;
  /**
   * Whether each workflow in use can be matched against live traffic, and
   * which of its steps no journey can reach or more than one workflow shares.
   */
  coverage(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<WorkflowCoverage>;
}

/** How many of the most recent journey's last steps the stop's panel shows. */
const RECENT_STEPS = 3;
/** Maximum recent journeys sampled to build an outside stop's request breakdown. */
const OUTSIDE_BREAKDOWN_SAMPLE_LIMIT = 100;
const STOP_JOURNEYS_CURSOR = 'journey_alert_stop_journeys';

const byCount = (a: JourneyAlertAgent, b: JourneyAlertAgent) =>
  b.count - a.count;

function aggregateAgentsAndEvidence(
  rows: readonly {
    readonly agent: string | null;
    readonly model: string | null;
    readonly proven: boolean;
    readonly count: number;
  }[],
): {
  readonly stopped: number;
  readonly agents: JourneyAlertAgent[];
  readonly proven: number;
  readonly inferred: number;
} {
  let stopped = 0;
  let proven = 0;
  let inferred = 0;
  const byAgent = new Map<string, JourneyAlertAgent>();
  for (const row of rows) {
    stopped += row.count;
    if (row.proven) proven += row.count;
    else inferred += row.count;
    const key = JSON.stringify([row.agent, row.model]);
    const existing = byAgent.get(key);
    if (existing === undefined)
      byAgent.set(key, { name: row.agent, model: row.model, count: row.count });
    else byAgent.set(key, { ...existing, count: existing.count + row.count });
  }
  return {
    stopped,
    agents: [...byAgent.values()].sort(byCount),
    proven,
    inferred,
  };
}

export function createJourneyAlertsService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly rawReader?: RawStoreReader | undefined;
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
}): JourneyAlertsService {
  const {
    database: db,
    accessContext = accessContextService,
    now = () => new Date(),
  } = deps;

  async function scopeOf(
    context: OrganizationAccessContext,
    workspaceId: string,
  ) {
    const workspace = await accessContext.requireWorkspace(
      db,
      context,
      workspaceId,
    );
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  }

  /** The member's own row: the token resolved it as active. */
  async function memberOf(context: OrganizationAccessContext) {
    const member = await findMemberAlertFields(db, {
      orgId: context.orgId,
      membershipId: context.membershipId,
    });
    if (member === undefined) throw recordNotFound('member');
    return member;
  }

  /**
   * The badge counts, of the open, unmuted, non-sign-in stops stored after
   * the member last opened Alerts, those the Open tab lists in the default
   * period: in table view every stop has a row, and the Open tab keeps an
   * open, unmuted one when agents stopped there in the period. A stop stored
   * now whose journeys all ended before that period has no row there, so it
   * is not counted. This reads that rule from the period's outcome counts
   * for those stops alone, current period only; nothing stored since is the
   * common case and reads no outcome.
   */
  async function countListedInDefaultPeriod(
    scope: WorkspaceScope,
    stopIds: readonly string[],
    at: Date,
  ): Promise<number> {
    if (stopIds.length === 0) return 0;
    const { from, to } = endedWithin(DEFAULT_JOURNEY_ALERT_PERIOD, at);
    const rows = await readOutcomeCounts(db, deps.rawReader, {
      ...scope,
      stopIds,
      window: { by: 'ended', previousFrom: from, from, to },
    });
    return new Set(
      rows.flatMap((row) =>
        row.current && row.count > 0 && row.stop_id !== null
          ? [row.stop_id]
          : [],
      ),
    ).size;
  }

  /** The same rule, read from a default-period table view already built. */
  function countListedInView(
    alerts: readonly JourneyAlertTableRow[],
    stopIds: readonly string[],
  ): number {
    const stored = new Set(stopIds);
    return alerts.filter(
      (row) =>
        stored.has(row.stopId) &&
        row.state === 'open' &&
        !row.muted &&
        row.stopped > 0,
    ).length;
  }

  return {
    async read(context, workspaceId, query) {
      const scope = await scopeOf(context, workspaceId);
      const member = await memberOf(context);
      const at = now();
      const table = query.view === 'table';
      const [view, newStopIds, liveWorkspace] = await Promise.all([
        readPeriodView(
          db,
          deps.rawReader,
          scope,
          endedWithin(query.period, at),
          { table },
        ),
        listStopIdsStoredAfter(db, { ...scope, after: member.alerts_seen_at }),
        findLiveWorkspace(db, scope),
      ]);
      if (liveWorkspace === undefined) throw recordNotFound('workspace');
      // The default table view already holds every row the badge counts.
      const newStops =
        table && query.period === DEFAULT_JOURNEY_ALERT_PERIOD
          ? countListedInView(view.alerts, newStopIds)
          : await countListedInDefaultPeriod(scope, newStopIds, at);
      return {
        period: query.period,
        jobs: view.jobs,
        outside: view.outside,
        probes: view.probes,
        newStops,
        hasAnyStops: view.hasAnyStops,
        settlementWindowMinutes: liveWorkspace.journey_window_minutes,
        ...(table ? tableFacets(view.alerts, query) : {}),
      };
    },

    async badge(context, workspaceId) {
      const scope = await scopeOf(context, workspaceId);
      const member = await memberOf(context);
      const newStopIds = await listStopIdsStoredAfter(db, {
        ...scope,
        after: member.alerts_seen_at,
      });
      return {
        newStops: await countListedInDefaultPeriod(scope, newStopIds, now()),
      };
    },

    async stop(context, params, query) {
      const scope = await scopeOf(context, params.workspaceId);
      const target = { ...scope, stopId: params.stopId };
      const numbered =
        query.view === 'table' ? await findNumberedStop(db, target) : undefined;
      const stop =
        query.view === 'table' ? numbered : await findStop(db, target);
      if (stop === undefined) throw recordNotFound('stop');
      const window = endedWithin(query.period, now());
      const workflowId = stop.workflow_id;
      if (stop.kind === 'job' && workflowId === null)
        throw new InvariantViolationError('A job stop names no workflow.');

      const [latestRows, stopRows, finishedRows, jobRow] = await Promise.all([
        readStopJourneys(db, deps.rawReader, {
          ...scope,
          stopId: stop.id,
          from: window.from,
          to: window.to,
          after: null,
          limit: stop.kind === 'outside' ? OUTSIDE_BREAKDOWN_SAMPLE_LIMIT : 1,
        }),
        readSingleStopAgents(db, deps.rawReader, {
          ...scope,
          stopId: stop.id,
          from: window.from,
          to: window.to,
        }),
        stop.kind === 'job' && workflowId !== null
          ? readJobFinishedAgents(db, deps.rawReader, {
              ...scope,
              workflowId,
              from: window.from,
              to: window.to,
            })
          : Promise.resolve(null),
        stop.kind === 'job' && workflowId !== null
          ? findJobInUse(db, { ...scope, workflowId })
          : Promise.resolve(undefined),
      ]);

      const jobSteps: readonly WorkflowStep[] =
        jobRow === undefined ? [] : readWorkflowContent(jobRow.content).steps;
      const stepKey = stop.kind === 'job' ? stepKeyOf(stop.stop_key) : null;
      const currentStepTitle =
        stepKey === null
          ? null
          : (jobSteps.find((each) => each.key === stepKey)?.title ?? null);

      const latest = latestRows[0];
      const stepJourneyIds =
        stop.kind === 'outside'
          ? latestRows.map((row) => row.journey_id)
          : latest === undefined
            ? []
            : [latest.journey_id];
      const [recentStepEvents, formerStepTitle] = await Promise.all([
        stepJourneyIds.length === 0
          ? Promise.resolve(null)
          : stepsOfJourneys(db, scope, deps.rawReader, stepJourneyIds),
        stop.kind === 'job' && stepKey !== null && currentStepTitle === null
          ? listStopVersions(db, { ...scope, stopIds: [stop.id] }).then(
              (versions) => {
                for (const row of versions) {
                  const title = readWorkflowContent(row.content).steps.find(
                    (step) => step.key === stepKey,
                  )?.title;
                  if (title !== undefined) return title;
                }
                return null;
              },
            )
          : Promise.resolve(currentStepTitle),
      ]);

      const recentJourney =
        latest === undefined
          ? null
          : {
              journeyId: latest.journey_id,
              agent: latest.agent,
              endedAt: latest.ended_at.toISOString(),
              steps: formatLastSteps(
                recentStepEvents?.get(latest.journey_id) ?? [],
                jobSteps,
                RECENT_STEPS,
              ),
            };

      const { stopped, agents, proven, inferred } =
        aggregateAgentsAndEvidence(stopRows);
      const common = {
        stopId: stop.id,
        firstSeenAt: stop.first_seen_at.toISOString(),
        stopped,
        agents,
        proven,
        inferred,
        recentJourney,
        replay: replayOf(stop),
        ...(numbered === undefined
          ? {}
          : {
              number: numbered.number,
              state: numbered.state,
              muted: numbered.muted,
            }),
      };

      if (stop.kind === 'outside') {
        const outsideParts = outsidePartsOf(stop.stop_key);
        const failedRequests = latestRows.map((row) =>
          lastFailedRequestOf(recentStepEvents?.get(row.journey_id) ?? []),
        );
        return {
          ...common,
          kind: 'outside',
          line: null,
          stepKey: null,
          stepTitle: null,
          surface: stop.entry_surface,
          ...outsideParts,
          outsideBreakdown:
            latestRows.length === 0
              ? null
              : buildOutsideBreakdown(
                  outsideParts.host,
                  outsideParts.answer,
                  failedRequests,
                ),
          finishedAgents: null,
        };
      }

      const finishedAgents: JourneyAlertAgent[] = (finishedRows ?? [])
        .map((row) => ({
          name: row.agent,
          model: row.model,
          count: row.count,
        }))
        .sort(byCount);

      return {
        ...common,
        kind: 'job',
        line: lineOf(stop),
        stepKey,
        stepTitle: formerStepTitle,
        surface: null,
        host: null,
        answer: null,
        outsideBreakdown: null,
        finishedAgents,
      };
    },

    changeStopStatus: createStopStatusService(db, accessContext),

    async stopJourneys(context, params, query) {
      const scope = await scopeOf(context, params.workspaceId);
      const stop = await findStop(db, { ...scope, stopId: params.stopId });
      if (stop === undefined) throw recordNotFound('stop');
      const window = endedWithin(query.period, now());
      const after =
        decodeTimestampTextCursor(STOP_JOURNEYS_CURSOR, query.cursor) ?? null;
      const rows = await readStopJourneys(db, deps.rawReader, {
        ...scope,
        stopId: stop.id,
        from: window.from,
        to: window.to,
        after,
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      // Outside known jobs, each journey is listed as its last failed
      // request: no job gives it words.
      const steps =
        stop.kind === 'outside'
          ? await stepsOfJourneys(
              db,
              scope,
              deps.rawReader,
              page.map((row) => row.journey_id),
            )
          : null;
      return {
        items: page.map((row) => ({
          journeyId: row.journey_id,
          endedAt: row.ended_at.toISOString(),
          request:
            steps === null
              ? null
              : lastFailedRequestOf(steps.get(row.journey_id) ?? []),
        })),
        nextCursor:
          rows.length > query.limit && last !== undefined
            ? encodeTimestampTextCursor(STOP_JOURNEYS_CURSOR, {
                at: last.ended_at,
                key: last.journey_id,
              })
            : null,
      };
    },

    async markSeen(context, workspaceId) {
      await scopeOf(context, workspaceId);
      const row = await markAlertsSeen(db, {
        orgId: context.orgId,
        membershipId: context.membershipId,
        at: now(),
      });
      if (row === undefined) throw recordNotFound('member');
      return {};
    },

    async setEmails(identity, orgId, input) {
      const access = await accessContext.requireOrganization(
        db,
        identity.principal,
        orgId,
      );
      const row = await setJourneyAlertEmails(db, {
        orgId: access.orgId,
        membershipId: access.membershipId,
        enabled: input.enabled,
      });
      if (row === undefined) throw recordNotFound('member');
      return { enabled: row.journey_alert_emails };
    },

    async coverage(context, workspaceId) {
      const scope = await scopeOf(context, workspaceId);
      return diagnoseWorkflowCoverage(await listJobsInUse(db, scope));
    },
  };
}
