import {
  readEarliestStopJourneys,
  readLatestStopJourneys,
} from './settled-journeys.js';
import type { RawStoreReader } from '../../adapters/raw-store/index.js';
import type {
  JourneyAlertAgent,
  JourneyAlertAnswer,
  JourneyAlertJourneyStep,
  JourneyAlertLineKind,
} from '@agentrail/contracts';
import type {
  DatabaseRuntime,
  JourneyAlertEntrySurface,
  JourneyAlertReplayReason,
} from '@agentrail/db';

import type { BulkAuditWriter } from '../../audit/audit-writer.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { SlackMessage } from '../../ports/integration-vendor.js';
import type { NotificationData } from '../notifications/catalog.js';
import type { NotificationService } from '../notifications/service.js';
import { normalizeHost } from '../../domain/request-path.js';
import { outsidePartsOf, stepKeyOf } from './matcher.js';
import {
  decideStopReplays,
  findLiveWorkspace,
  listJourneyAlertEmails,
  listSimulationAgentNames,
  listStopsByIds,
  normalizeSimulationAgentName,
  recordStopsSlack,
  type WorkspaceScope,
} from './repository.js';
import {
  launchStopReplays,
  type ReplayLaunching,
  type ReplayLaunchOutcome,
} from './replay-service.js';
import {
  postToAlertChannel,
  webLink,
  type SlackAlerts,
  type SlackDelivery,
} from './slack-delivery.js';
import {
  lastFailedRequestOf,
  lastStepsOf,
  lineOf,
  readPeriodView,
  stepsOfJourneys,
} from './view.js';
import {
  countWords,
  agentWords,
  answersWords,
  countedAnswersWords,
  lineWords,
  notPossibleWords,
  outsideWords,
  sentence,
  utcWords,
} from './words.js';

/**
 * The first alert for the new stops one alerts pass found:
 * what it says about each stop, read once; one email to the Admins; each
 * stop's replay decision; and one Slack message. Each is one step of the
 * first-alert function, so a retry repeats only the one that failed.
 */

/** One new stop, as the alert says it. */
export interface FirstAlertStop {
  readonly stopId: string;
  readonly kind: 'job' | 'outside';
  readonly workflowId: string | null;
  readonly jobTitle: string | null;
  /** A job stop's line; null outside known jobs. */
  readonly line: JourneyAlertLineKind | null;
  /** The step's title in the version agents were counted against, else its key. */
  readonly stepTitle: string | null;
  readonly surface: JourneyAlertEntrySurface | null;
  readonly host: string | null;
  /**
   * An outside group's first failed request, as its method and path template
   * (`GET /.well-known/oauth-authorization-server`); null for a job stop, or
   * when the first journey's failed step carries no request.
   */
  readonly request: string | null;
  /**
   * A refused line's answers, an outside group's one answer, or the answers
   * production tracking gave a did-not-continue line (`unknown`).
   */
  readonly answers: readonly JourneyAlertAnswer[];
  /** Journeys that stopped here so far: every one, with no period. */
  readonly stopped: number;
  readonly firstSeenAt: string;
  /** The job's numbers so far; null outside known jobs. */
  readonly soFar: {
    readonly counted: number;
    readonly finished: number;
    readonly lines: readonly {
      readonly stopId: string;
      readonly kind: JourneyAlertLineKind;
      readonly stepTitle: string;
      readonly stopped: number;
    }[];
  } | null;
  readonly agents: readonly JourneyAlertAgent[];
  /** The agents that finished the job (decision 10); null outside known jobs. */
  readonly finishedAgents: readonly JourneyAlertAgent[] | null;
  readonly proven: number;
  readonly inferred: number;
  /** A job stop's most recent journey; null outside known jobs. */
  readonly recentJourney: {
    readonly journeyId: string;
    readonly agent: string | null;
    readonly steps: readonly JourneyAlertJourneyStep[];
  } | null;
  /** Why no replay runs; null when nothing stops one, so it launches. */
  readonly replayReason: JourneyAlertReplayReason | null;
  /** The agent the replay runs: the earliest journey's. */
  readonly replayAgent: string | null;
}

/** Everything the alert says, as plain data an Inngest step can keep. */
export interface FirstAlert {
  readonly scope: WorkspaceScope;
  readonly workspaceName: string;
  readonly stops: readonly FirstAlertStop[];
}

export interface FirstAlertService {
  /** Null when the workspace was deleted or its organization is not active. */
  read(
    scope: WorkspaceScope,
    stopIds: readonly string[],
  ): Promise<FirstAlert | null>;
  email(alert: FirstAlert): Promise<{ readonly sentTo: number }>;
  slack(alert: FirstAlert): Promise<SlackDelivery>;
  /**
   * Decides and stores each listed stop's replay (section 7, steps 1–3):
   * the reason none can run, where one applies. Returns the job stops no
   * reason stops, whose replay launches.
   */
  decideReplays(
    scope: WorkspaceScope,
    stopIds: readonly string[],
  ): Promise<{ readonly toLaunch: string[] }>;
  /**
   * The replay launch (section 7, step 4) for the stops `decideReplays`
   * left to launch, through `launchRun`; a stop whose replay still cannot
   * launch is returned with what was found, and nothing is stored on it.
   */
  launchReplays(
    scope: WorkspaceScope,
    stopIds: readonly string[],
  ): Promise<ReplayLaunchOutcome>;
}

/**
 * A stop's journeys are not stored for a moment: the linker relinked the
 * journey that stopped there, deleting its row (and, by cascade, its
 * outcome) before inserting the new one, which the next pass evaluates.
 * Retried: the journey is back once that pass has run.
 */
export class StopJourneysRelinkingError extends Error {
  override readonly name = 'StopJourneysRelinkingError';
  readonly retriable = true;

  constructor() {
    super(
      'Reading a journey alert stop found no stored journey that stopped there: the linker is relinking it.',
    );
  }
}

/** How many of a journey's last steps an alert shows. */
const RECENT_STEPS = 3;

/**
 * The job step it matched in the job's words (`Create an API key (201)`),
 * else `POST /emails (422)`, or an MCP tool's name.
 */
function stepText(step: JourneyAlertJourneyStep): string {
  const action =
    step.jobStepTitle !== null
      ? step.jobStepTitle
      : step.tool !== null
        ? `Called the ${step.tool} tool`
        : step.method !== null && step.path !== null
          ? `${step.method.toUpperCase()} ${step.path}`
          : step.surface;
  return step.status === null ? action : `${action} (${String(step.status)})`;
}

const agentsCount = (count: number) => countWords(count, 'agent');

/** `41 counted · 36 finished · 3 refused at "Send the email" · …`. */
function soFarWords(soFar: NonNullable<FirstAlertStop['soFar']>): string {
  return [
    `${String(soFar.counted)} counted`,
    `${String(soFar.finished)} finished`,
    ...soFar.lines.map(
      (line) =>
        `${String(line.stopped)} ${lineWords(line.kind, line.stepTitle)}`,
    ),
  ].join(' · ');
}

/**
 * What a did-not-continue stop's journeys did after its step. Those the
 * rules read made no further request (`never_reached`); those production
 * tracking decided went quiet there (`unknown`), which says nothing of
 * their requests.
 */
function didNotContinueText(stop: FirstAlertStop): string {
  const completed = `They completed "${stepTitleOf(stop)}"`;
  const tracked = stop.answers.reduce((sum, each) => sum + each.count, 0);
  if (tracked === 0)
    return `${completed}, got no error, and made no further request.`;
  if (tracked >= stop.stopped)
    return `${completed}; ${answersWords(stop.answers)}.`;
  return `${completed}. ${String(stop.stopped - tracked)} made no further request; ${countedAnswersWords(stop.answers)}.`;
}

/** What the email and Slack say about the stop's replay. */
function replayText(stop: FirstAlertStop, channel: 'email' | 'slack'): string {
  if (stop.replayReason !== null)
    return notPossibleWords(stop.replayReason, stop.replayAgent);
  return channel === 'email'
    ? 'We started a replay to find out why. Its explanation will be in the next summary.'
    : 'Replay running…';
}

/** `Send a first email: 3 agents refused at "Send the email"`. */
function titleOf(stop: FirstAlertStop): string {
  if (stop.kind === 'outside')
    return `${agentsCount(stop.stopped)} got ${outsideWordsOf(stop)}${firstRequestWords(stop)}`;
  return `${jobTitleOf(stop)}: ${agentsCount(stop.stopped)} ${lineWords(lineOfAlert(stop), stepTitleOf(stop))}`;
}

function lineOfAlert(stop: FirstAlertStop): JourneyAlertLineKind {
  // A job stop always has a line; the read sets both together.
  if (stop.line === null)
    throw new InvariantViolationError('A job stop in an alert has no line.');
  return stop.line;
}

// The read sets a job stop's job and step titles together with its line.
function jobTitleOf(stop: FirstAlertStop): string {
  if (stop.jobTitle === null)
    throw new InvariantViolationError('A job stop in an alert has no job.');
  return stop.jobTitle;
}

function stepTitleOf(stop: FirstAlertStop): string {
  if (stop.stepTitle === null)
    throw new InvariantViolationError('A job stop in an alert has no step.');
  return stop.stepTitle;
}

function outsideWordsOf(stop: FirstAlertStop): string {
  const answer = stop.answers[0];
  if (stop.host === null || answer === undefined)
    throw new InvariantViolationError(
      'An outside-known-jobs stop has no host or answer.',
    );
  return outsideWords(stop.host, answer.answer);
}

/** `, first at GET /.well-known/oauth-authorization-server`, or nothing. */
function firstRequestWords(stop: FirstAlertStop): string {
  return stop.request === null ? '' : `, first at ${stop.request}`;
}

/** The email's subject, for how many stops it lists (section 10). */
function subjectOf(alert: FirstAlert): string {
  const [only] = alert.stops;
  const jobTitles = new Set(alert.stops.map((stop) => stop.jobTitle));
  if (alert.stops.length === 1 && only !== undefined) {
    // One agent is "an agent is", never "agents are".
    const who = only.stopped === 1 ? 'An agent is' : 'Agents are';
    return only.kind === 'outside'
      ? `${who} stopping outside your known jobs on ${alert.workspaceName}`
      : `${who} stopping at a new place in ${jobTitleOf(only)}`;
  }
  const count = String(alert.stops.length);
  const [jobTitle] = jobTitles;
  return jobTitles.size === 1 && jobTitle !== null && jobTitle !== undefined
    ? `Agents are stopping at ${count} new places in ${jobTitle}`
    : `Agents are stopping at ${count} new places on ${alert.workspaceName}`;
}

interface ReplayDecision {
  readonly reason: JourneyAlertReplayReason | null;
  readonly agent: string | null;
}

export function createFirstAlertService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly rawReader?: RawStoreReader | undefined;
  readonly notifications: NotificationService;
  readonly slack?: SlackAlerts;
  /** Absent where simulations do not run. */
  readonly replays?: ReplayLaunching;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly audit?: BulkAuditWriter;
  readonly now?: () => Date;
}): FirstAlertService {
  const { database: db, notifications, slack } = deps;
  const now = deps.now ?? (() => new Date());

  /**
   * Section 7, steps 1–3, in order, per stop, from the stop's earliest
   * journey: no job, an agent simulations cannot run, no recorded model.
   */
  async function replayDecisions(
    scope: WorkspaceScope,
    stops: readonly { readonly id: string; readonly kind: 'job' | 'outside' }[],
  ): Promise<Map<string, ReplayDecision>> {
    const jobIds = stops
      .filter((stop) => stop.kind === 'job')
      .map((stop) => stop.id);
    const earliest = await readEarliestStopJourneys(db, deps.rawReader, {
      ...scope,
      stopIds: jobIds,
    });
    const runnable = await listSimulationAgentNames(
      db,
      earliest.flatMap((row) => (row.agent === null ? [] : [row.agent])),
    );
    const firstOf = new Map(earliest.map((row) => [row.stop_id, row]));
    return new Map<string, ReplayDecision>(
      stops.map((stop) => {
        if (stop.kind === 'outside')
          return [stop.id, { reason: 'no_job', agent: null }];
        const first = firstOf.get(stop.id);
        // The stop was stored with an outcome naming it, and outcomes go
        // only with their journey, whose relinked row the next pass names.
        if (first === undefined) throw new StopJourneysRelinkingError();
        if (
          first.agent === null ||
          !runnable.has(normalizeSimulationAgentName(first.agent))
        )
          return [
            stop.id,
            { reason: 'agent_not_runnable', agent: first.agent },
          ];
        if (first.model === null)
          return [
            stop.id,
            { reason: 'model_not_recorded', agent: first.agent },
          ];
        return [stop.id, { reason: null, agent: first.agent }];
      }),
    );
  }

  async function readStops(scope: WorkspaceScope, stopIds: readonly string[]) {
    const stops = await listStopsByIds(db, { ...scope, stopIds });
    // The event names stops the pass inserted, and stops are never deleted.
    if (stops.length !== new Set(stopIds).size)
      throw new InvariantViolationError(
        'A journey alert names a stop the workspace does not hold.',
      );
    return stops;
  }

  return {
    async read(scope, stopIds) {
      const workspace = await findLiveWorkspace(db, scope);
      if (workspace === undefined) return null;
      const stops = await readStops(scope, stopIds);
      const jobStops = stops.filter((stop) => stop.kind === 'job');
      // Every outcome, with no period: the stop's numbers so far, however
      // old its journeys, and a job counted against a version no longer
      // ready is still listed under its workflow's title (claim 9).
      const [view, latest, replays] = await Promise.all([
        readPeriodView(db, deps.rawReader, scope, { by: 'all' }),
        readLatestStopJourneys(db, deps.rawReader, {
          ...scope,
          stopIds: jobStops.map((stop) => stop.id),
        }),
        replayDecisions(scope, stops),
      ]);
      const latestOf = new Map(latest.map((row) => [row.stop_id, row]));
      // An outside group names the request its first journey failed on.
      const firstSteps = await stepsOfJourneys(
        db,
        scope,
        deps.rawReader,
        stops
          .filter((stop) => stop.kind === 'outside')
          .map((stop) => stop.first_journey_id),
      );
      const recentSteps = await lastStepsOf(
        db,
        scope,
        deps.rawReader,
        jobStops.flatMap((stop) => {
          const row = latestOf.get(stop.id);
          return row === undefined
            ? []
            : [{ journeyId: row.journey_id, workflowId: stop.workflow_id }];
        }),
        RECENT_STEPS,
      );

      const alertStops = stops.map((stop): FirstAlertStop => {
        const replay = replays.get(stop.id);
        // Decided above for every stop read.
        if (replay === undefined)
          throw new InvariantViolationError(
            'A journey alert stop has no replay decision.',
          );
        const common = {
          stopId: stop.id,
          firstSeenAt: stop.first_seen_at.toISOString(),
          replayReason: replay.reason,
          replayAgent: replay.agent,
        };

        if (stop.kind === 'outside') {
          const group = view.outside.find((each) => each.stopId === stop.id);
          if (group === undefined) throw new StopJourneysRelinkingError();
          const { host, answer } = outsidePartsOf(stop.stop_key);
          return {
            ...common,
            kind: 'outside',
            workflowId: null,
            jobTitle: null,
            line: null,
            stepTitle: null,
            surface: group.surface,
            host,
            // Only a request on the group's own host names it: a journey
            // stored again under the same id may end elsewhere.
            request: lastFailedRequestOf(
              (firstSteps.get(stop.first_journey_id) ?? []).filter(
                (step) =>
                  step.http !== null &&
                  normalizeHost(step.http.host) === normalizeHost(host),
              ),
            ),
            answers: [{ answer, count: group.stopped }],
            stopped: group.stopped,
            soFar: null,
            agents: group.agents,
            finishedAgents: null,
            proven: group.proven,
            inferred: group.inferred,
            recentJourney: null,
          };
        }

        const job = view.jobs.find(
          (each) => each.workflowId === stop.workflow_id,
        );
        const stepKey = stepKeyOf(stop.stop_key);
        const step = job?.steps.find((each) => each.key === stepKey);
        const line = step?.lines.find((each) => each.stopId === stop.id);
        const recent = latestOf.get(stop.id);
        // With no period, the view lists every job and stop with an
        // outcome; a stop with none is one whose journey is being relinked.
        if (
          job === undefined ||
          step === undefined ||
          line === undefined ||
          recent === undefined
        )
          throw new StopJourneysRelinkingError();
        return {
          ...common,
          kind: 'job',
          workflowId: job.workflowId,
          jobTitle: job.title,
          line: lineOf(stop),
          stepTitle: step.title ?? step.key,
          surface: null,
          request: null,
          host: null,
          answers: line.answers,
          stopped: line.stopped,
          soFar: {
            counted: job.counted,
            finished: job.finished,
            lines: job.steps.flatMap((each) =>
              each.lines
                .filter(
                  (other) =>
                    other.kind !== 'waiting_on_sign_in' && other.stopped > 0,
                )
                .map((other) => ({
                  stopId: other.stopId,
                  kind: other.kind,
                  stepTitle: each.title ?? each.key,
                  stopped: other.stopped,
                })),
            ),
          },
          agents: line.agents,
          finishedAgents: view.finishedAgents.get(job.workflowId) ?? [],
          proven: line.proven,
          inferred: line.inferred,
          recentJourney: {
            journeyId: recent.journey_id,
            agent: recent.agent,
            steps: recentSteps.get(recent.journey_id) ?? [],
          },
        };
      });
      return {
        scope,
        workspaceName: workspace.name,
        stops: alertStops,
      };
    },

    async email(alert) {
      const to = await listJourneyAlertEmails(db, alert.scope.orgId);
      const data: NotificationData<'journey_alert_first'> = {
        workspace_name: alert.workspaceName,
        workspace_id: alert.scope.workspaceId,
        subject: subjectOf(alert),
        heading:
          alert.stops.length > 1
            ? 'For the first time, agents stopped at these places.'
            : alert.stops[0]?.stopped === 1
              ? 'For the first time, an agent stopped here.'
              : 'For the first time, agents stopped here.',
        stops: alert.stops.map((stop) => ({
          stop_id: stop.stopId,
          kind: stop.kind,
          workflow_id: stop.workflowId,
          title: titleOf(stop),
          answer_text:
            stop.line === 'refused'
              ? `${sentence(answersWords(stop.answers))}.`
              : stop.line === 'did_not_continue'
                ? didNotContinueText(stop)
                : null,
          first_seen: utcWords(new Date(stop.firstSeenAt)),
          stopped: stop.stopped,
          so_far_text: stop.soFar === null ? null : soFarWords(stop.soFar),
          stopped_agents_text: stop.agents.map(agentWords).join(', '),
          finished_agents_text:
            stop.finishedAgents === null
              ? null
              : stop.finishedAgents.map(agentWords).join(', '),
          proven: stop.proven,
          inferred: stop.inferred,
          recent_journey:
            stop.recentJourney === null
              ? null
              : {
                  journey_id: stop.recentJourney.journeyId,
                  agent: stop.recentJourney.agent,
                  steps: stop.recentJourney.steps.map((step) => ({
                    text: stepText(step),
                  })),
                },
          replay_text: replayText(stop, 'email'),
        })),
      };
      await notifications.sendToEach({ type: 'journey_alert_first', to, data });
      return { sentTo: to.length };
    },

    async slack(alert) {
      if (slack === undefined) return { kind: 'not_sent' };
      const delivery = await postToAlertChannel(
        db,
        slack,
        alert.scope,
        slackMessageOf(alert, slack),
      );
      if (delivery.kind !== 'not_sent')
        await recordStopsSlack(db, {
          ...alert.scope,
          stopIds: alert.stops.map((stop) => stop.stopId),
          state: delivery.kind,
          channelId: delivery.kind === 'sent' ? delivery.channelId : null,
          ts: delivery.kind === 'sent' ? delivery.ts : null,
        });
      return delivery;
    },

    async decideReplays(scope, stopIds) {
      const stops = await readStops(scope, stopIds);
      const decisions = await replayDecisions(scope, stops);
      await decideStopReplays(
        db,
        scope,
        [...decisions].flatMap(([stopId, { reason }]) =>
          reason === null ? [] : [{ stopId, reason }],
        ),
      );
      return {
        toLaunch: [...decisions].flatMap(([stopId, { reason }]) =>
          reason === null ? [stopId] : [],
        ),
      };
    },

    async launchReplays(scope, stopIds) {
      const stops = await readStops(scope, stopIds);
      return launchStopReplays(
        {
          database: db,
          rawReader: deps.rawReader,
          replays: deps.replays,
          wakeRunner: deps.wakeRunner,
          ...(deps.audit === undefined ? {} : { audit: deps.audit }),
          now,
        },
        scope,
        stops.map((stop) => {
          // `decideReplays` leaves only job stops to launch.
          if (stop.workflow_id === null)
            throw new InvariantViolationError(
              'A journey alert replay to launch is not a job stop.',
            );
          return { id: stop.id, workflowId: stop.workflow_id };
        }),
      );
    },
  };
}

/** One Slack message listing every new stop (section 10). */
function slackMessageOf(alert: FirstAlert, slack: SlackAlerts): SlackMessage {
  const [only] = alert.stops;
  const heading =
    alert.stops.length > 1
      ? `Agents stopped at ${String(alert.stops.length)} new places on ${alert.workspaceName}`
      : `${only?.stopped === 1 ? 'An agent' : 'Agents'} stopped ${only?.kind === 'outside' ? 'outside your known jobs' : 'at a new place'} on ${alert.workspaceName}`;
  const evidence = (stop: FirstAlertStop) =>
    `proven ${String(stop.proven)}, inferred ${String(stop.inferred)}`;
  const lines = alert.stops.flatMap((stop): SlackMessage['lines'] => {
    if (stop.kind === 'outside')
      return [
        {
          lead: 'Outside known jobs:',
          text: `${outsideWordsOf(stop)}${firstRequestWords(stop)}`,
        },
        {
          lead: null,
          text: `${agentsCount(stop.stopped)} · ${stop.agents.map(agentWords).join(', ')} · ${evidence(stop)}`,
        },
        { lead: null, text: replayText(stop, 'slack') },
      ];
    const line = lineOfAlert(stop);
    const answer =
      line === 'refused'
        ? `: ${answersWords(stop.answers)}`
        : stop.answers.length > 0
          ? `: ${countedAnswersWords(stop.answers)}`
          : '';
    const here = line === 'refused' ? 'refused here' : 'did not continue here';
    const soFar =
      stop.soFar === null
        ? ''
        : [
            `${String(stop.soFar.counted)} counted`,
            `${String(stop.soFar.finished)} finished`,
            `${String(stop.stopped)} ${here}`,
            ...stop.soFar.lines
              .filter((other) => other.stopId !== stop.stopId)
              .map(
                (other) =>
                  `${String(other.stopped)} ${lineWords(other.kind, other.stepTitle)}`,
              ),
          ].join(' · ');
    return [
      {
        lead: stop.jobTitle,
        text: `→ ${lineWords(line, stepTitleOf(stop))}${answer}`,
      },
      { lead: null, text: `So far: ${soFar}` },
      {
        lead: null,
        text: `Stopped: ${stop.agents.map(agentWords).join(' · ')} · Finished: ${(stop.finishedAgents ?? []).map(agentWords).join(', ')} · ${evidence(stop)}`,
      },
      { lead: null, text: replayText(stop, 'slack') },
    ];
  });
  const links =
    alert.stops.length === 1 && only !== undefined
      ? [
          {
            label: 'See the journeys',
            url: webLink(slack, '/alerts', { stop: only.stopId }),
          },
          ...(only.workflowId === null
            ? []
            : [
                {
                  label: 'Open the job',
                  url: webLink(slack, '/alerts', { job: only.workflowId }),
                },
              ]),
        ]
      : [{ label: 'Open Alerts', url: webLink(slack, '/alerts') }];
  return { tone: 'alert', heading, lines, links };
}
