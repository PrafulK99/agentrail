export {
  maskCredentials,
  maskCredentialsDeep,
  maskRunTokens,
  maskRunTokensDeep,
} from './mask.js';

/**
 * How a service reports a failure and proves it is alive, with no error
 * reporter's SDK: the report's tags, user and grouping are worked out here,
 * and a backend sends them. Core ships the no-op backend; the hosted product
 * passes its Sentry one.
 */

/** The services that report failures, each one value of the `service` tag. */
export type Service =
  'api' | 'simulation-runner' | 'agent-readiness-worker' | 'credential-gateway';

/**
 * The ids of the work a failure belongs to. Each is a tag, because a
 * reporter searches tags; the user is the reporter's own user id, which also
 * counts the people an issue reached.
 */
export interface WorkIds {
  readonly requestId?: string;
  readonly orgId?: string;
  readonly workspaceId?: string;
  readonly userId?: string;
  readonly job?: string;
  /** The Inngest run a job's work belongs to. */
  readonly runId?: string;
  readonly scanId?: string;
  readonly simulationRunId?: string;
  readonly journeyId?: string;
  /** The Ask Agentrail conversation a job or request answers in. */
  readonly conversationId?: string;
}

const WORK_TAGS = {
  requestId: 'request_id',
  orgId: 'org_id',
  workspaceId: 'workspace_id',
  job: 'job',
  runId: 'inngest_run_id',
  scanId: 'scan_id',
  simulationRunId: 'simulation_run_id',
  journeyId: 'journey_id',
  conversationId: 'conversation_id',
} as const satisfies Partial<Record<keyof WorkIds, string>>;

/**
 * The first error in the cause chain that names a provider: a route's wrapper
 * error carries the provider only on its cause.
 */
function providerErrorOf(error: unknown): object | undefined {
  const seen = new Set<unknown>();
  for (
    let current = error;
    typeof current === 'object' && current !== null && !seen.has(current);
    current = Reflect.get(current, 'cause')
  ) {
    seen.add(current);
    if (typeof Reflect.get(current, 'provider') === 'string') return current;
  }
  return undefined;
}

/**
 * The provider an error names and the status it answered with, as tags, so
 * "every Anthropic 400" is one search. Read from the error's own fields.
 */
function errorTags(error: unknown): Record<string, string> {
  if (typeof error !== 'object' || error === null) return {};
  const tags: Record<string, string> = {};
  const provider: unknown = Reflect.get(error, 'provider');
  const status: unknown = Reflect.get(error, 'status');
  // Lower-cased: an error says "Parallel" in its message and another
  // "parallel" in its id, and one search must find both.
  if (typeof provider === 'string') tags.provider = provider.toLowerCase();
  if (typeof status === 'number') tags.status = String(status);
  return tags;
}

/**
 * One issue per kind of provider failure. Without this an issue that
 * already alerted swallows every later failure grouped with it -- a changed
 * key's 401 arrived inside the old "credit too low" issue and never posted.
 */
export function providerFingerprint(error: unknown): string[] | undefined {
  const failing = providerErrorOf(error);
  if (!failing) return undefined;
  const provider: unknown = Reflect.get(failing, 'provider');
  const status: unknown = Reflect.get(failing, 'status');
  // Why it failed, from the most stable field the error has: a gateway's
  // `reason` or an onboarding provider's `code` (closed sets), else a model
  // error's `failure`, which is the provider's own words. A research
  // provider's `failure` carries a rate limit's counters and reset time, so
  // it is never read when a `code` exists.
  const reason: unknown =
    Reflect.get(failing, 'reason') ??
    Reflect.get(failing, 'code') ??
    Reflect.get(failing, 'failure');
  return [
    failing.constructor.name,
    String(provider).toLowerCase(),
    typeof status === 'number' ? String(status) : '',
    typeof reason === 'string' ? reason : '',
  ];
}

/** What a service adds to a report beyond the work's ids. */
export interface FailureDetails {
  /** Searchable labels of the service's own, such as a runner's container. */
  readonly tags?: Readonly<Record<string, string>>;
  /** A named block of facts shown on the event, such as a request's route. */
  readonly context?: {
    readonly name: string;
    readonly value: Readonly<Record<string, unknown>>;
  };
}

/** One failure as every backend sends it. */
export interface FailureReport {
  readonly error: unknown;
  /** The work's ids, then the provider and status, then the service's own. */
  readonly tags: Readonly<Record<string, string>>;
  readonly userId?: string;
  /** What the reporter groups issues by; absent, its own grouping. */
  readonly fingerprint?: readonly string[];
  readonly context?: FailureDetails['context'];
}

/** Where reports and check-ins go. */
export interface TelemetryBackend {
  report(failure: FailureReport): void;
  /** The process is alive and its work loop answered, every `minutes`. */
  checkIn(monitor: string, minutes: number): void;
}

/** Core's backend: nothing is sent anywhere. */
export const noopTelemetry: TelemetryBackend = {
  report: () => undefined,
  checkIn: () => undefined,
};

/**
 * The report of a failure with the ids of the work it belongs to: the same
 * tags the same way, whichever service reports it. The tags and the
 * fingerprint read the same error: the one that names the provider, which
 * for a route's wrapper is its cause.
 */
export function failureReport(
  error: unknown,
  ids: WorkIds,
  details: FailureDetails = {},
): FailureReport {
  const tags: Record<string, string> = {};
  for (const [field, tag] of Object.entries(WORK_TAGS)) {
    const value = ids[field as keyof typeof WORK_TAGS];
    if (value !== undefined) tags[tag] = value;
  }
  Object.assign(
    tags,
    errorTags(providerErrorOf(error) ?? error),
    details.tags ?? {},
  );
  const fingerprint = providerFingerprint(error);
  return {
    error,
    tags,
    ...(ids.userId === undefined ? {} : { userId: ids.userId }),
    ...(fingerprint ? { fingerprint } : {}),
    ...(details.context ? { context: details.context } : {}),
  };
}

/** Reports failures through one backend: the one place a service does. */
export function failureReporterFor(
  backend: TelemetryBackend,
): (error: unknown, ids: WorkIds, details?: FailureDetails) => void {
  return (error, ids, details) => {
    backend.report(failureReport(error, ids, details));
  };
}

/**
 * Tells a backend's monitor the process is alive and its work loop answered.
 * Called on every loop turn, it checks in at most once per interval; the
 * monitor raises an issue when a check-in is `minutes` plus its margin late.
 */
export function heartbeatFor(
  backend: TelemetryBackend,
): (monitor: string, minutes: number, now?: () => number) => () => void {
  return (monitor, minutes, now = Date.now) => {
    let last: number | undefined;
    return () => {
      const at = now();
      if (last !== undefined && at - last < minutes * 60_000) return;
      last = at;
      backend.checkIn(monitor, minutes);
    };
  };
}

export interface SpanOptions {
  readonly name: string;
  readonly op: string;
  readonly forceTransaction?: boolean;
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface ProcessTelemetry {
  readonly enabled: boolean;
  report(
    error: unknown,
    ids: WorkIds,
    details?: FailureDetails,
    level?: 'warning',
    fingerprint?: readonly string[],
  ): void;
  span<T>(options: SpanOptions, run: () => T): T;
  flush(timeoutMs: number): Promise<unknown>;
}

const noopProcessTelemetry: ProcessTelemetry = {
  enabled: false,
  report: () => undefined,
  span: (_options, run) => run(),
  flush: () => Promise.resolve(),
};

let processTelemetry = noopProcessTelemetry;

/** Installed by the process entrypoint before it loads instrumented services. */
export function configureProcessTelemetry(
  adapter: ProcessTelemetry,
): () => void {
  const previous = processTelemetry;
  processTelemetry = adapter;
  return () => {
    processTelemetry = previous;
  };
}

export function telemetryForProcess(): ProcessTelemetry {
  return processTelemetry;
}
