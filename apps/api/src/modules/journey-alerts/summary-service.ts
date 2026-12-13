import type {
  JourneyAlertJob,
  JourneyAlertLine,
  JourneyAlertOutsideStop,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { SlackMessage } from '../../ports/integration-vendor.js';
import type { NotificationData } from '../notifications/catalog.js';
import type { NotificationService } from '../notifications/service.js';
import {
  findLiveWorkspace,
  listJourneyAlertEmails,
  listReplaysFinishedBetween,
  listWorkspacesToSummarize,
  recordStopsSlack,
  type WorkspacePage,
  type WorkspaceScope,
} from './repository.js';
import {
  postToAlertChannel,
  webLink,
  type SlackAlerts,
  type SlackDelivery,
} from './slack-delivery.js';
import { endedWithin, readPeriodView } from './view.js';
import { readStopFirstJourneyAgents } from './settled-journeys.js';
import type { RawStoreReader } from '../../adapters/raw-store/index.js';
import {
  countWords,
  agentCountsWords,
  answerWords,
  answersWords,
  countedAnswersWords,
  lineWords,
  outsideWords,
  pacificWords,
  replayWords,
  sentence,
  surfaceWords,
  trendWords,
} from './words.js';

/**
 * The daily summary: the 24 hours before the run against the 24 hours
 * before that, each day holding the outcomes the pass stored in it, less
 * journeys that ended before the day's start minus the workspace's window.
 * A job is listed when any of its numbers changed, or a stop of it had its
 * replay finish in the day, an outside group when its count did;
 * nothing changed, nothing is sent.
 *
 * The same message, headed "Agents already stop at these steps" ("…outside
 * your known jobs" when it lists outside groups alone), lists the
 * stops a workspace's first pass stored, with their last 30 days: agents
 * stopped there before alerts watched, so they get no first alert each.
 * The pass never lists a sign-in stop there (decision 3).
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** The summary's scan reaches back over both days it compares. */
const SCAN_MS = 2 * DAY_MS;

/**
 * The agent of the journey that raised each listed job stop's first alert:
 * the one its saved replay decision is about.
 */
async function replayAgentsOf(
  db: DatabaseRuntime['db'],
  reader: RawStoreReader | undefined,
  scope: WorkspaceScope,
  jobs: readonly JourneyAlertJob[],
): Promise<Record<string, string | null>> {
  const stopIds = jobs.flatMap((job) =>
    job.steps.flatMap((step) => step.lines.map((line) => line.stopId)),
  );
  if (stopIds.length === 0) return {};
  const rows = await readStopFirstJourneyAgents(db, reader, {
    ...scope,
    stopIds,
  });
  return Object.fromEntries(rows.map((row) => [row.stop_id, row.agent]));
}

export interface Summary {
  /** The daily summary, or the stops a first pass found. */
  readonly kind: 'daily' | 'already_seen';
  readonly scope: WorkspaceScope;
  readonly workspaceName: string;
  readonly from: string;
  readonly to: string;
  readonly jobs: readonly JourneyAlertJob[];
  readonly outside: readonly JourneyAlertOutsideStop[];
  /** The stops whose replay finished in the day, listed with their explanation. */
  readonly finishedReplays: readonly string[];
  /** Per job, the agents that finished it in the later day or period. */
  readonly finishedAgents: Readonly<
    Record<string, readonly { name: string | null; count: number }[]>
  >;
  /**
   * Per listed job stop, the agent of the journey that raised its first
   * alert, named where its replay can't run.
   */
  readonly replayAgents: Readonly<Record<string, string | null>>;
}

export interface JourneyAlertsSummaryService {
  /** The cross-tenant scan: workspaces with a job or outside outcome stored in the 48 hours before `at`. */
  workspacesToSummarize(
    page: WorkspacePage & { readonly at: Date },
  ): Promise<WorkspaceScope[]>;
  /**
   * What changed in the 24 hours before `at`, a replay finishing included;
   * null when nothing did, or the workspace is gone.
   */
  read(scope: WorkspaceScope, at: Date): Promise<Summary | null>;
  /**
   * The stops a first pass stored, with their last 30 days; null when the
   * workspace is gone or no journey there is stored any more. `launching`
   * are the stops whose replay launches once the message is sent: they
   * read as running.
   */
  readAlreadySeen(
    scope: WorkspaceScope,
    stopIds: readonly string[],
    launching: readonly string[],
  ): Promise<Summary | null>;
  email(summary: Summary): Promise<{ readonly sentTo: number }>;
  slack(summary: Summary): Promise<SlackDelivery>;
}

const lines = (job: JourneyAlertJob) => job.steps.flatMap((step) => step.lines);

function jobChanged(
  job: JourneyAlertJob,
  finishedReplays: ReadonlySet<string>,
): boolean {
  return (
    job.counted !== job.previous.counted ||
    job.finished !== job.previous.finished ||
    lines(job).some(
      (line) =>
        line.stopped !== line.previousStopped ||
        finishedReplays.has(line.stopId),
    )
  );
}

/**
 * A job's lines with a journey in either day, or whose replay finished in
 * it, each with its step's title.
 */
function listedLines(
  job: JourneyAlertJob,
  finishedReplays: ReadonlySet<string>,
): { line: JourneyAlertLine; stepTitle: string }[] {
  return job.steps.flatMap((step) =>
    step.lines
      .filter(
        (line) =>
          line.stopped > 0 ||
          line.previousStopped > 0 ||
          finishedReplays.has(line.stopId),
      )
      .map((line) => ({ line, stepTitle: step.title ?? step.key })),
  );
}

/**
 * `9 refused at "Send the email": rejected it as invalid (422)`, `3 did not
 * continue after "Add a sending domain"`, `5 waiting on sign-in at "Send the
 * email" (401)`.
 */
function lineText(line: JourneyAlertLine, stepTitle: string): string {
  const head = `${String(line.stopped)} ${lineWords(line.kind, stepTitle)}`;
  switch (line.kind) {
    case 'refused':
      return line.answers.length === 0
        ? head
        : `${head}: ${answersWords(line.answers)}`;
    // Answers only where production tracking decided (`unknown`), counted:
    // the rest made no further request.
    case 'did_not_continue':
      return line.answers.length === 0
        ? head
        : `${head}: ${countedAnswersWords(line.answers)}`;
    case 'waiting_on_sign_in':
      return `${head} (401)`;
  }
}

/** `12 of 41 agents stopped (up from 2)`; sign-in is not stopped. */
function headlineOf(job: JourneyAlertJob, daily: boolean): string {
  const counts = `${String(job.stopped)} of ${countWords(job.counted, 'agent')} stopped`;
  return daily
    ? `${counts} (${trendWords(job.stopped, job.previous.stopped)})`
    : counts;
}

/** `Not found (404) on api.mailer.example: 11 agents (up from 4)`. */
function outsideText(stop: JourneyAlertOutsideStop, daily: boolean): string {
  const count = countWords(stop.stopped, 'agent');
  return `${sentence(outsideWords(stop.host, stop.answer))}: ${count}${daily ? ` (${trendWords(stop.stopped, stop.previousStopped)})` : ''}`;
}

export function createJourneyAlertsSummaryService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Where a `clickhouse_settled` workspace's settled journeys are read. */
  readonly rawReader?: RawStoreReader | undefined;
  readonly notifications: NotificationService;
  readonly slack?: SlackAlerts;
  readonly now?: () => Date;
}): JourneyAlertsSummaryService {
  const { database: db, notifications, slack, now = () => new Date() } = deps;

  return {
    workspacesToSummarize(page) {
      return listWorkspacesToSummarize(db, {
        after: page.after,
        limit: page.limit,
        since: new Date(page.at.getTime() - SCAN_MS),
      });
    },

    async read(scope, at) {
      const workspace = await findLiveWorkspace(db, scope);
      if (workspace === undefined) return null;
      const window = {
        by: 'stored',
        previousFrom: new Date(at.getTime() - 2 * DAY_MS),
        from: new Date(at.getTime() - DAY_MS),
        to: at,
        windowMinutes: workspace.journey_window_minutes,
      } as const;
      const finishedReplays = await listReplaysFinishedBetween(db, {
        ...scope,
        from: window.from,
        to: window.to,
      });
      // A finished replay's job is listed even when it has no version in use
      // and no outcome in either day.
      const view = await readPeriodView(db, deps.rawReader, scope, window, {
        listedStopIds: finishedReplays,
        activeOnly: true,
      });
      const finished = new Set(finishedReplays);
      const jobs = view.jobs.filter((job) => jobChanged(job, finished));
      const outside = view.outside.filter(
        (stop) => stop.stopped !== stop.previousStopped,
      );
      if (jobs.length === 0 && outside.length === 0) return null;
      return {
        kind: 'daily',
        scope,
        workspaceName: workspace.name,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        jobs,
        outside,
        finishedReplays,
        finishedAgents: Object.fromEntries(view.finishedAgents),
        replayAgents: await replayAgentsOf(db, deps.rawReader, scope, jobs),
      };
    },

    async readAlreadySeen(scope, stopIds, launching) {
      const workspace = await findLiveWorkspace(db, scope);
      if (workspace === undefined) return null;
      const window = endedWithin('30d', now());
      const view = await readPeriodView(db, deps.rawReader, scope, window, {
        activeOnly: true,
      });
      const named = new Set(stopIds);
      const toLaunch = new Set(launching);
      const jobs = view.jobs.flatMap((job) => {
        const steps = job.steps
          .map((step) => ({
            ...step,
            lines: step.lines
              .filter((line) => named.has(line.stopId))
              .map((line) =>
                toLaunch.has(line.stopId)
                  ? {
                      ...line,
                      replay: {
                        state: 'running' as const,
                        reason: null,
                        explanation: null,
                      },
                    }
                  : line,
              ),
          }))
          .filter((step) => step.lines.length > 0);
        return steps.length === 0 ? [] : [{ ...job, steps }];
      });
      const outside = view.outside.filter((stop) => named.has(stop.stopId));
      if (jobs.length === 0 && outside.length === 0) return null;
      return {
        kind: 'already_seen',
        scope,
        workspaceName: workspace.name,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        jobs,
        outside,
        finishedReplays: [],
        finishedAgents: Object.fromEntries(view.finishedAgents),
        replayAgents: await replayAgentsOf(db, deps.rawReader, scope, jobs),
      };
    },

    async email(summary) {
      const to = await listJourneyAlertEmails(db, summary.scope.orgId);
      const daily = summary.kind === 'daily';
      const finishedReplays = new Set(summary.finishedReplays);
      const window = `${pacificWords(new Date(summary.from))} to ${pacificWords(new Date(summary.to))} Pacific time`;
      const data: NotificationData<'journey_alert_summary'> = {
        workspace_name: summary.workspaceName,
        workspace_id: summary.scope.workspaceId,
        subject: daily
          ? `${summary.workspaceName}: where agents stopped in the last 24 hours`
          : `${summary.workspaceName}: ${alreadySeenHeading(summary).toLowerCase()}`,
        heading: daily
          ? 'Where agents stopped in the last 24 hours'
          : alreadySeenHeading(summary),
        window_text: daily ? `${window}, against the day before` : window,
        jobs: summary.jobs.map((job) => {
          const finished = summary.finishedAgents[job.workflowId] ?? [];
          return {
            workflow_id: job.workflowId,
            title: job.title,
            headline: headlineOf(job, daily),
            counted: job.counted,
            stopped: job.stopped,
            previous_stopped: job.previous.stopped,
            finished_text:
              finished.length === 0
                ? null
                : `Finished: ${agentCountsWords(finished)}.`,
            lines: listedLines(job, finishedReplays).map(
              ({ line, stepTitle }) => ({
                stop_id: line.stopId,
                kind: line.kind,
                text: lineText(line, stepTitle),
                stopped: line.stopped,
                previous_stopped: line.previousStopped,
                agents_text: agentCountsWords(line.agents),
                replay_text: replayWords(
                  line.replay,
                  summary.replayAgents[line.stopId] ?? null,
                ),
              }),
            ),
          };
        }),
        outside: summary.outside.map((stop) => ({
          stop_id: stop.stopId,
          surface: surfaceWords(stop.surface),
          text: outsideText(stop, daily),
          stopped: stop.stopped,
          previous_stopped: stop.previousStopped,
          agents_text: agentCountsWords(stop.agents),
          replay_text: replayWords(stop.replay),
        })),
      };
      await notifications.sendToEach({
        type: 'journey_alert_summary',
        to,
        data,
      });
      return { sentTo: to.length };
    },

    async slack(summary) {
      if (slack === undefined) return { kind: 'not_sent' };
      const delivery = await postToAlertChannel(
        db,
        slack,
        summary.scope,
        slackMessageOf(summary, slack),
      );
      // A first pass's stops hold the message's thread, as a first alert's
      // do, so the replays launched after it reply there (decision 7).
      if (summary.kind === 'already_seen' && delivery.kind !== 'not_sent')
        await recordStopsSlack(db, {
          ...summary.scope,
          stopIds: [
            ...summary.jobs.flatMap((job) =>
              lines(job).map((line) => line.stopId),
            ),
            ...summary.outside.map((stop) => stop.stopId),
          ],
          state: delivery.kind,
          channelId: delivery.kind === 'sent' ? delivery.channelId : null,
          ts: delivery.kind === 'sent' ? delivery.ts : null,
        });
      return delivery;
    },
  };
}

/**
 * A first pass's heading: "at these steps" while it lists a job's step; an
 * outside group has none, so a message of outside groups alone says so.
 */
function alreadySeenHeading(summary: Summary): string {
  return summary.jobs.length === 0
    ? 'Agents already stop outside your known jobs'
    : 'Agents already stop at these steps';
}

/**
 * The short answer Slack shows: the status code alone, `(422)`. A
 * did-not-continue line's answers are counted, as they cover only the
 * journeys production tracking decided.
 */
function shortAnswers(line: JourneyAlertLine): string {
  if (line.answers.length === 0) return '';
  if (
    line.kind === 'refused' &&
    line.answers.length === 1 &&
    line.answers[0] !== undefined
  )
    return ` (${shortAnswer(line.answers[0].answer)})`;
  return ` (${line.answers.map((each) => `${shortAnswer(each.answer)} ×${String(each.count)}`).join(', ')})`;
}

function shortAnswer(answer: string): string {
  return /^\d+$/u.test(answer) ? answer : answerWords(answer);
}

function slackMessageOf(summary: Summary, slack: SlackAlerts): SlackMessage {
  const daily = summary.kind === 'daily';
  const finishedReplays = new Set(summary.finishedReplays);
  const jobLines = summary.jobs.map((job) => {
    const parts = listedLines(job, finishedReplays)
      .filter(
        ({ line }) => line.stopped > 0 || finishedReplays.has(line.stopId),
      )
      .map(({ line, stepTitle }) => {
        const words =
          line.kind === 'waiting_on_sign_in'
            ? `${String(line.stopped)} ${lineWords(line.kind, stepTitle)} (401).`
            : `${String(line.stopped)} ${lineWords(line.kind, stepTitle)}${shortAnswers(line)}.`;
        // Each stop's replay, as the email says it: its own
        // sentence, which ends in its own full stop.
        const replay = replayWords(
          line.replay,
          summary.replayAgents[line.stopId] ?? null,
        );
        return replay === null ? words : `${words} ${replay}`;
      })
      .join(' ');
    const counts = `${String(job.stopped)} of ${String(job.counted)} stopped${daily ? ` (${trendWords(job.stopped, job.previous.stopped)})` : ''}.`;
    return {
      lead: `${job.title}:`,
      text: `${counts}${parts === '' ? '' : ` ${parts}`}`,
    };
  });
  const outside =
    summary.outside.length === 0
      ? []
      : [
          {
            lead: 'Outside known jobs:',
            text: `${summary.outside
              .map(
                (stop) =>
                  `${String(stop.stopped)} at ${shortAnswer(stop.answer)} on ${stop.host}${daily ? ` (${trendWords(stop.stopped, stop.previousStopped)})` : ''}`,
              )
              .join('; ')}.`,
          },
        ];
  return {
    tone: 'summary',
    heading: daily
      ? `${summary.workspaceName}: where agents stopped in the last 24 hours`
      : `${alreadySeenHeading(summary)} on ${summary.workspaceName} (last 30 days)`,
    lines: [...jobLines, ...outside],
    links: [{ label: 'Open Alerts', url: webLink(slack, '/alerts') }],
  };
}
