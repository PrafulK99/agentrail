import {
  readWorkflowContent,
  type WorkflowStep,
  type WorkflowStepMatch,
} from '@agentrail/contracts';
import type {
  JourneyAlertEntrySurface,
  WorkflowAttemptState,
} from '@agentrail/db';
import { callFailed } from '@agentrail/capture-schema';
import {
  HTTP_DISCOVERY,
  isMcpTransportDiagnostic,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import {
  ANY_PATH,
  normalizeHost,
  requestMatches,
  type MatchedRequest,
  withoutQuery,
} from '../../domain/request-path.js';

/**
 * Reads one settled agent journey against the workspace's jobs in use and
 * says where it finished or stopped. Pure: the alerts pass reads the journey, its steps, the jobs
 * and the production attempts, and writes what this returns.
 */

/**
 * Scanners and probes: an agent journey under one of these names gets one
 * `probe` outcome and nothing else, unless production tracking recorded an
 * attempt for the journey (tracked attempts take precedence).
 */
export const PROBE_ACTOR_NAMES: ReadonlySet<string> = new Set([
  'probe',
  'mcp-fingerprint-probe',
  'internet-census-mcp-scanner',
]);

/** One agent journey, as the pass reads it from `linked_journeys`. */
export interface AlertJourney {
  readonly actorName: string | null;
  /** Its `journey_events`, in `start_ms` order. */
  readonly steps: readonly LinkageEvent[];
}

/** A workflow's version in use, with steps. */
export interface AlertJob {
  readonly workflowId: string;
  readonly workflowVersionId: string;
  readonly steps: readonly WorkflowStep[];
}

/**
 * The workspace's jobs in use as the matcher reads them. A version with no
 * steps (written from the job alone) has nothing a journey could match, so
 * it is no alert job.
 */
export function alertJobsOf<
  Row extends {
    readonly workflowId: string;
    readonly workflowVersionId: string;
    readonly content: unknown;
  },
>(rows: readonly Row[]): (AlertJob & Omit<Row, 'content'>)[] {
  return rows.flatMap(({ content, ...row }) => {
    const { steps } = readWorkflowContent(content);
    return steps.length === 0 ? [] : [{ ...row, steps }];
  });
}

/** A production `workflow_attempts` row whose start event may be the journey's. */
export interface AlertAttempt {
  readonly workflowId: string;
  readonly startEventId: string;
  readonly state: WorkflowAttemptState;
}

export type JourneyOutcome =
  | { readonly kind: 'probe' }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'outside';
      /**
       * The surface word, from the failed call itself; stored only with a
       * new group, never part of its key.
       */
      readonly surface: JourneyAlertEntrySurface;
      /** `<lowercased host> <answer>`: `api.mailer.example 404`. */
      readonly stopKey: string;
      readonly answer: string;
    }
  | {
      readonly kind: 'job';
      readonly workflowId: string;
      readonly workflowVersionId: string;
      readonly result: 'finished';
    }
  | {
      readonly kind: 'job';
      readonly workflowId: string;
      readonly workflowVersionId: string;
      readonly result: 'stopped';
      /** The step's key, `after:<step key>` or `sign_in:<step key>`. */
      readonly stopKey: string;
      readonly answer: string;
    };

/**
 * `evaluate_later`: a production attempt the journey started is still
 * pending, so the journey is read again on a later pass.
 */
export type JourneyMatch =
  | { readonly kind: 'evaluated'; readonly outcomes: readonly JourneyOutcome[] }
  | { readonly kind: 'evaluate_later' };

/** An alert job always has steps (`alertJobsOf`). */
export class JobWithoutStepsError extends Error {
  constructor(workflowId: string) {
    super(`The alert job of workflow ${workflowId} has no steps`);
    this.name = 'JobWithoutStepsError';
  }
}

/**
 * A journey counts in a job without a tracked attempt only when one of its
 * calls matched one of the job's steps, so the job was reached.
 */
export class CountedJobNeverReachedError extends Error {
  constructor(workflowId: string) {
    super(
      `A journey counted in workflow ${workflowId} without reaching any of its steps`,
    );
    this.name = 'CountedJobNeverReachedError';
  }
}

export const NEVER_REACHED = 'never_reached';
/** Production tracking saw the attempt go quiet: its state is `unknown`. */
export const TRACKING_UNKNOWN = 'unknown';

const SIGN_IN_PREFIX = 'sign_in:';
const AFTER_PREFIX = 'after:';

/** How a job's stop reads: its stop key's kind. */
export type JobStopKind = 'refused' | 'did_not_continue' | 'waiting_on_sign_in';

/** The kind of a job stop's key: `sign_in:…`, `after:…`, or a step's own key. */
export function stopKindOf(stopKey: string): JobStopKind {
  if (stopKey.startsWith(SIGN_IN_PREFIX)) return 'waiting_on_sign_in';
  if (stopKey.startsWith(AFTER_PREFIX)) return 'did_not_continue';
  return 'refused';
}

/** The workflow step a job stop's key names. */
export function stepKeyOf(stopKey: string): string {
  if (stopKey.startsWith(SIGN_IN_PREFIX))
    return stopKey.slice(SIGN_IN_PREFIX.length);
  if (stopKey.startsWith(AFTER_PREFIX))
    return stopKey.slice(AFTER_PREFIX.length);
  return stopKey;
}

/**
 * An outside group's host and answer, from its stop key `<host> <answer>`:
 * a host holds no space, so the key splits at its first.
 */
export function outsidePartsOf(stopKey: string): {
  readonly host: string;
  readonly answer: string;
} {
  const at = stopKey.indexOf(' ');
  return { host: stopKey.slice(0, at), answer: stopKey.slice(at + 1) };
}

export function matchJourney(
  journey: AlertJourney,
  jobs: readonly AlertJob[],
  attempts: readonly AlertAttempt[],
): JourneyMatch {
  const steps = journey.steps.filter(
    (event) => !isMcpTransportDiagnostic(event),
  );
  const eventIds = new Set(journey.steps.map((event) => event.id));

  const tracked = new Map<AlertJob, Exclude<WorkflowAttemptState, 'pending'>>();
  for (const job of jobs) {
    const attempt = attemptOf(
      attempts.filter(
        (each) =>
          each.workflowId === job.workflowId && eventIds.has(each.startEventId),
      ),
    );
    if (attempt === 'pending') return { kind: 'evaluate_later' };
    if (attempt !== null) tracked.set(job, attempt);
  }
  // A production attempt the journey started outweighs its actor name: only
  // a probe-named journey production tracking never saw is a probe.
  if (
    tracked.size === 0 &&
    journey.actorName !== null &&
    PROBE_ACTOR_NAMES.has(journey.actorName)
  )
    return { kind: 'evaluated', outcomes: [{ kind: 'probe' }] };

  const reads = new Map(jobs.map((job) => [job, readJob(job, steps)]));
  const counted = plainFit(jobs, steps, reads);
  const inJobs = jobs.filter((job) => counted.has(job) || tracked.has(job));
  const outcomes = inJobs.flatMap((job) =>
    decide(job, reads.get(job), tracked.get(job) ?? null),
  );
  if (outcomes.length > 0) return { kind: 'evaluated', outcomes };
  // Counted only in jobs it is unknown in: neither finished nor stopped, and
  // not an outside drop either.
  if (inJobs.length > 0)
    return { kind: 'evaluated', outcomes: [{ kind: 'none' }] };
  return { kind: 'evaluated', outcomes: [outside(steps)] };
}

/**
 * Where the rules put a job: `not_reached` when no call matched a step;
 * `unknown` when the step that decides it was answered only where the answer
 * was not read, so it is neither finished nor stopped.
 */
type JobRead =
  | { readonly result: 'finished' }
  | { readonly result: 'not_reached' }
  | { readonly result: 'unknown' }
  | {
      readonly result: 'stopped';
      readonly stopKey: string;
      readonly answer: string;
    };

/**
 * A job step is reached when a journey call matches it, completed when one
 * of those is known to have succeeded. A call whose answer was not read (an
 * MCP tool call with no recorded result) is unknown: it neither completes
 * nor fails a step. Finished when the last step is completed. Otherwise, at
 * the last reached step: an unknown answer there and none succeeded → the
 * job is unknown, neither finished nor stopped; every answer failed →
 * refused there, or waiting on sign-in when that answer was 401 (decisions
 * 2 and 3); else it did not continue after the last step it completed
 * (section 4.4).
 */
function readJob(job: AlertJob, steps: readonly LinkageEvent[]): JobRead {
  const reads = job.steps.map((step) => {
    const matching = steps.filter((event) => stepMatches(step, event));
    const failed = matching.findLast((event) => callFailed(event) === true);
    return {
      key: step.key,
      reached: matching.length > 0,
      completed: matching.some((event) => callFailed(event) === false),
      unknown: matching.some((event) => callFailed(event) === null),
      answer: failed === undefined ? null : answerOf(failed),
    };
  });
  if (reads.at(-1)?.completed === true) return { result: 'finished' };
  const lastReached = reads.findLast((read) => read.reached);
  if (lastReached === undefined) return { result: 'not_reached' };
  if (!lastReached.completed && lastReached.unknown)
    return { result: 'unknown' };
  // Reached, not completed and nothing unknown: every call there failed, so
  // it has an answer.
  if (!lastReached.completed && lastReached.answer !== null)
    return lastReached.answer === '401'
      ? {
          result: 'stopped',
          stopKey: `${SIGN_IN_PREFIX}${lastReached.key}`,
          answer: '401',
        }
      : {
          result: 'stopped',
          stopKey: lastReached.key,
          answer: lastReached.answer,
        };
  // The last reached step is completed, so a completed step exists.
  const lastCompleted = reads.findLast((read) => read.completed);
  if (lastCompleted === undefined)
    throw new CountedJobNeverReachedError(job.workflowId);
  return {
    result: 'stopped',
    stopKey: `${AFTER_PREFIX}${lastCompleted.key}`,
    answer: NEVER_REACHED,
  };
}

/**
 * The jobs a journey counts in by the plain fit (decision 5): every job
 * owning a call no other job's specific steps match; failing that,
 * the smallest jobs (fewest steps, each one tied) whose steps match
 * every call matched to any job step; and, in any case, every job it
 * finished. Outside the first rule a job of several steps counts only when
 * the journey reached it apart from its last step (`reachedApart`): a call
 * to a last step several jobs share (`GET /done`) begins none of them.
 * When no job's steps match every matched call (`[[A,B],[C,D]]`), choosing
 * among them would be a guess, so the journey counts in none of them by
 * this rule (decision 3).
 */
function plainFit(
  jobs: readonly AlertJob[],
  steps: readonly LinkageEvent[],
  reads: ReadonlyMap<AlertJob, JobRead>,
): Set<AlertJob> {
  const owners = steps
    .map((event) =>
      jobs.filter((job) => job.steps.some((step) => stepMatches(step, event))),
    )
    .filter((matched) => matched.length > 0);
  const soleOwned = new Set<AlertJob>();
  for (const matched of owners)
    if (matched.length === 1 && matched[0] !== undefined)
      soleOwned.add(matched[0]);
  const reachedApart = (job: AlertJob): boolean => {
    if (job.steps.length === 1 || soleOwned.has(job)) return true;
    const terminal = job.steps.at(-1);
    if (terminal === undefined) return false;
    return job.steps
      .slice(0, -1)
      .some((step) =>
        steps.some(
          (event) => stepMatches(step, event) && !stepMatches(terminal, event),
        ),
      );
  };
  const counted = new Set(soleOwned);
  if (counted.size === 0 && owners.length > 0) {
    const covering = jobs.filter(
      (job) =>
        reachedApart(job) && owners.every((matched) => matched.includes(job)),
    );
    if (covering.length > 0) {
      const fewest = Math.min(...covering.map((job) => job.steps.length));
      for (const job of covering)
        if (job.steps.length === fewest) counted.add(job);
    }
  }
  for (const job of jobs)
    if (reads.get(job)?.result === 'finished' && reachedApart(job))
      counted.add(job);
  return counted;
}

/**
 * A production attempt decides instead of the rules (decision 4):
 * completed → finished; failed → the rules' stop, or refused at the last
 * step (answer `failed`) where the rules found it finished, unknown or never
 * reached; unknown → the rules' stop, or did not continue after the last
 * step with answer `unknown`, so the words say production tracking saw it
 * go quiet rather than that it made no further request. With no attempt, a
 * job the rules read as unknown has no outcome.
 */
function decide(
  job: AlertJob,
  read: JobRead | undefined,
  attempt: Exclude<WorkflowAttemptState, 'pending'> | null,
): JourneyOutcome | [] {
  const base = {
    kind: 'job',
    workflowId: job.workflowId,
    workflowVersionId: job.workflowVersionId,
  } as const;
  if (attempt === 'completed') return { ...base, result: 'finished' };
  if (read?.result === 'stopped') return { ...base, ...read };
  if (attempt === null) {
    if (read?.result === 'finished') return { ...base, result: 'finished' };
    if (read?.result === 'unknown') return [];
    throw new CountedJobNeverReachedError(job.workflowId);
  }
  const last = job.steps.at(-1);
  if (last === undefined) throw new JobWithoutStepsError(job.workflowId);
  return attempt === 'failed'
    ? { ...base, result: 'stopped', stopKey: last.key, answer: 'failed' }
    : {
        ...base,
        result: 'stopped',
        stopKey: `${AFTER_PREFIX}${last.key}`,
        answer: TRACKING_UNKNOWN,
      };
}

/** The deciding state among the journey's attempts of one workflow. */
function attemptOf(
  attempts: readonly AlertAttempt[],
): WorkflowAttemptState | null {
  for (const state of ['pending', 'completed', 'failed', 'unknown'] as const)
    if (attempts.some((attempt) => attempt.state === state)) return state;
  return null;
}

/**
 * A transport request advertises the endpoint, never the tool. Apply the
 * same rule to configured fallbacks and to calls matching a path template.
 */
export function isMcpTransport(
  request: Pick<MatchedRequest, 'method' | 'path'>,
): boolean {
  return (
    (request.method === '*' || request.method.toUpperCase() === 'POST') &&
    withoutQuery(request.path)
      .replace(/\/+$/u, '')
      .toLowerCase()
      .endsWith('/mcp')
  );
}

function stepMatches(step: WorkflowStep, event: LinkageEvent): boolean {
  // When a step defines a specific MCP tool call alongside a transport-level
  // `request` fallback (e.g. `POST /mcp`), an uninspected edge event cannot
  // distinguish which tool ran and would otherwise match every MCP step at once.
  const hasSpecificMcpCall = step.alternatives.some(
    ({ match }) => match.kind === 'mcp_call' && match.tool !== '*',
  );
  return step.alternatives.some(({ match }) =>
    alternativeMatches(match, event, hasSpecificMcpCall),
  );
}

/**
 * The key of the first job step a journey step matches, by the same specific
 * alternatives the funnel reads; null when it matches none. An alert says a
 * matched step in the job's words.
 */
export function matchedStepKey(
  event: LinkageEvent,
  steps: readonly WorkflowStep[],
): string | null {
  return steps.find((step) => stepMatches(step, event))?.key ?? null;
}

/**
 * Whether a specific alternative matches a journey step. Wildcards (a path
 * of `*` or `/*`, a tool of `*`) never count; packages, commands
 * and repositories never reach live traffic. The MCP server is not compared:
 * live traffic never carries the name an agent's config gives it.
 */
function alternativeMatches(
  match: WorkflowStepMatch,
  event: LinkageEvent,
  hasSpecificMcpCall: boolean,
): boolean {
  const { http } = event;
  if (http === null) return false;
  switch (match.kind) {
    case 'request':
      return (
        !ANY_PATH.has(match.path) &&
        event.surface !== 'mcp' &&
        !(
          hasSpecificMcpCall &&
          (event.surface === 'edge' ||
            isMcpTransport(match) ||
            isMcpTransport(http))
        ) &&
        requestMatches(http, match.method, match.host, match.path)
      );
    case 'mcp_call':
      return (
        match.tool !== '*' &&
        event.surface === 'mcp' &&
        http.tool === match.tool
      );
    case 'browser':
      return (
        !ANY_PATH.has(match.path) &&
        (event.surface === 'browser' || event.surface === 'edge') &&
        // Live paths keep only allowlisted query parameters, so a step's
        // page query (`/analytics?view=agent-tools`) is not compared.
        requestMatches(http, 'GET', match.host, withoutQuery(match.path))
      );
    case 'package_install':
    case 'command':
    case 'repo':
      return false;
  }
}

/** The answer a failed step got: its error status, else the MCP error kind. */
function answerOf(event: LinkageEvent): string {
  const status = event.http?.status ?? null;
  if (status !== null && status >= 400) return String(status);
  if ((event.content?.errorCode ?? null) !== null) return 'jsonrpc_error';
  return 'mcp_tool_error';
}

/**
 * A journey that counts in no job (section 4.5): an outside drop when its
 * last call failed and it did not end at a sign-in wall, grouped by that
 * call's host and answer alone (decision 6), with the surface word the
 * call itself gives, which a new group is stored under;
 * else `none`, so the pass never reads it again. A failed call with no
 * HTTP part names no host, so it makes no group: `none`.
 */
function outside(steps: readonly LinkageEvent[]): JourneyOutcome {
  if (endsAtSignInWall(steps)) return { kind: 'none' };
  const last = steps.at(-1);
  if (last === undefined || callFailed(last) !== true || last.http === null)
    return { kind: 'none' };
  const answer = answerOf(last);
  return {
    kind: 'outside',
    surface: surfaceOf(last),
    stopKey: `${normalizeHost(last.http.host)} ${answer}`,
    answer,
  };
}

/** An MCP call is the MCP server, a browser page docs, anything else the API. */
function surfaceOf(event: LinkageEvent): JourneyAlertEntrySurface {
  if (event.surface === 'mcp') return 'mcp';
  if (event.surface === 'browser') return 'docs';
  return 'api';
}

/** Sign-in is a 401 (decision 2); a 403 is a refusal. */
function isSignIn(event: LinkageEvent): boolean {
  return event.http?.status === 401;
}

const DISCOVERY_FILES: ReadonlySet<string> = new Set([
  '/auth.md',
  '/openapi.json',
]);

/**
 * A read of a discovery document before any token, whatever recorded it and
 * whatever it was answered: a step Argus's own recorder files as one, or a
 * `GET` of a path holding a `/.well-known/` segment anywhere (an MCP server's
 * `/mcp/.well-known/oauth-protected-resource` too), `/auth.md` or
 * `/openapi.json` whose header names are known and hold no `authorization`.
 */
function isDiscoveryRead(event: LinkageEvent): boolean {
  if (event.kind === HTTP_DISCOVERY) return true;
  const { http } = event;
  const names = event.actor.transport?.headerNames;
  if (http === null || names === undefined) return false;
  if (http.method.toUpperCase() !== 'GET') return false;
  const [path = ''] = http.path.split('?');
  if (!path.includes('/.well-known/') && !DISCOVERY_FILES.has(path))
    return false;
  return !names.toLowerCase().split(',').includes('authorization');
}

/**
 * A sign-in wall (section 4.6): a 401 followed only by discovery reads or
 * more 401s on the same host. A later call on that host that was neither
 * means it got past sign-in.
 */
function endsAtSignInWall(steps: readonly LinkageEvent[]): boolean {
  return steps.some((step, index) => {
    if (!isSignIn(step)) return false;
    const host = step.http === null ? undefined : normalizeHost(step.http.host);
    return steps
      .slice(index + 1)
      .every(
        (later) =>
          isDiscoveryRead(later) ||
          (isSignIn(later) &&
            later.http !== null &&
            normalizeHost(later.http.host) === host),
      );
  });
}
