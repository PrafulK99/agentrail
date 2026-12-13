import { randomUUID } from 'node:crypto';

import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_STAMP_HEADER,
  SIMULATION_MODEL_CALL_HEADER,
} from '@agentrail/simulation-tokens';
import type { Logger } from 'pino';

import type { RefusalReason } from '../forwarding/provider-refusal.js';
import { reportFailure } from '../observability/report.js';

/**
 * Each call's usage, sent to the control plane when the call ends, and each
 * refusal a provider gave a run's call, sent when it is seen.
 *
 * With the persona forward, these are the gateway's only connections to
 * anything but a provider. Each carries a gateway stamp, made with the
 * run-token secret, because a container holds a run token and must not be
 * able to report usage, or a refusal, of its own.
 *
 * A report the control plane could not take -- no connection, no answer in
 * time, a 5xx -- is sent again, as the runner's report is: after 2, 4, then
 * every 6 seconds, until it is taken or refused, or this process stops. A 4xx
 * is an answer about the report itself and is never sent again. A usage
 * report keeps its call ID on every retry.
 */

/**
 * One call's usage, in the shape the control plane's usage route takes. The
 * route's own schema is the authority: a report that drifts from it is
 * refused with a 4xx, which is logged below, never silently dropped.
 */
export interface UsageReport {
  readonly executionId: string;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens: number | null;
  /**
   * When the provider began answering this operation, by this gateway's
   * clock: an ordinary call's answering headers -- the try that was
   * answered, when a refused one was waited out first -- or a WebSocket
   * answer's `response.created`. ISO 8601.
   */
  readonly answeredAt: string;
  /** Whether the provider's own end of the answer was seen. */
  readonly completed: boolean;
}

/**
 * A provider refusing a run's call: a rate limit or an overload this gateway
 * waits out, or no credit or quota, which only we can fix. The control plane
 * keeps it against the execution, so a run the provider refused is not
 * blamed on its agent.
 */
export interface ProviderRefusalReport {
  readonly executionId: string;
  readonly provider: string;
  readonly status: number;
  readonly reason: RefusalReason;
  /** When this gateway saw it. ISO 8601. */
  readonly at: string;
  /**
   * Earliest time to try again, from the provider's retry hint or the
   * gateway's backoff fallback. Absent for final refusals (`credit`, `quota`).
   * ISO 8601.
   */
  readonly retryAt?: string;
}

export interface UsageSender {
  /**
   * `callId` names the provider call the report is for, and is carried on
   * every try, so the control plane counts the call once however often it
   * arrives. A call the gateway read itself gets a new id; one an image
   * reported for itself (Cursor's turn, `POST /r/<token>/usage`) keeps the
   * id the agent gave it, so the image sending it again is the same call.
   */
  send(report: UsageReport, callId?: string): void;
  /**
   * Resolves once the control plane has taken the refusal or refused it --
   * which is logged and reported here. It is sent again until one of those,
   * as a usage report is: the caller decides how long to wait for it.
   */
  sendRefusal(report: ProviderRefusalReport): Promise<void>;
  /** How many reports are still waiting to be taken. */
  readonly pending: () => number;
  /** Resolves once none is waiting. */
  readonly settled: () => Promise<void>;
}

/**
 * The control plane answered a report with a 4xx: the report itself is wrong,
 * so what the call spent, or that its provider refused it, is never recorded.
 * Ours to fix.
 */
export class UsageReportRefusedError extends Error {
  override readonly name = 'UsageReportRefusedError';

  constructor(
    readonly report: 'usage report' | 'provider refusal report',
    readonly status: number,
    /** The API's id for the request, which finds the API's own log of it. */
    readonly requestId: string | null,
  ) {
    super(
      `sending a ${report} failed: the control plane answered ${String(status)}`,
    );
  }
}

/** What each kind of report is called, and where it goes. */
const ROUTES = {
  'usage report': '/internal/simulations/usage',
  'provider refusal report': '/internal/simulations/provider-refusals',
} as const;

type ReportKind = keyof typeof ROUTES;

/** Every outbound call is bounded; the runner gives the same call this long. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The wait grows by this much per try, up to three times it. */
const BACKOFF_MS = 2_000;
const LONGEST_WAIT_IN_BACKOFFS = 3;

export function createUsageSender(options: {
  /** Where the control plane is: its address, without a path. */
  readonly controlUrl: string;
  /** The run-token secret. It never crosses the wire. */
  readonly secret: string;
  readonly logger: Logger;
  readonly now: () => Date;
  /** Injected so a test can wait less. */
  readonly backoffMs?: number;
  /** Injected so a test drives this without a listening socket. */
  readonly fetch?: typeof globalThis.fetch;
}): UsageSender {
  const backoffMs = options.backoffMs ?? BACKOFF_MS;
  let pending = 0;
  let whenSettled: (() => void) | undefined;

  /** Whether the report was taken or refused, so asking again is pointless. */
  const tryOnce = async (
    kind: ReportKind,
    report: UsageReport | ProviderRefusalReport,
    callId?: string,
  ): Promise<boolean> => {
    try {
      const url = new URL(ROUTES[kind], options.controlUrl);
      const response = await (options.fetch ?? globalThis.fetch)(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(callId === undefined
            ? {}
            : { [SIMULATION_MODEL_CALL_HEADER]: callId }),
          [SIMULATION_GATEWAY_STAMP_HEADER]: mintSimulationGatewayStamp({
            secret: options.secret,
            issuedAt: options.now(),
          }),
        },
        body: JSON.stringify(report),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      // The answer's body says nothing the status does not, and one left
      // unread holds its connection open.
      await response.body?.cancel();
      if (response.ok) return true;
      if (
        response.status === 400 &&
        kind === 'provider refusal report' &&
        'retryAt' in report
      ) {
        options.logger.warn(
          {
            executionId: report.executionId,
            requestId: response.headers.get('x-request-id'),
          },
          'the control plane rejected a provider refusal report with retryAt; retrying without retryAt',
        );
        const legacyReport: ProviderRefusalReport = {
          executionId: report.executionId,
          provider: report.provider,
          status: report.status,
          reason: report.reason,
          at: report.at,
        };
        return tryOnce(kind, legacyReport, callId);
      }
      if (response.status >= 400 && response.status < 500) {
        const refused = new UsageReportRefusedError(
          kind,
          response.status,
          response.headers.get('x-request-id'),
        );
        options.logger.error(
          { executionId: report.executionId, err: refused },
          `the control plane refused a ${kind}`,
        );
        reportFailure(refused, report.executionId);
        return true;
      }
      options.logger.warn(
        { executionId: report.executionId, status: response.status },
        `the control plane could not take a ${kind}; sending it again`,
      );
      return false;
    } catch (error: unknown) {
      // No connection, or no answer in time: the two ways a fetch fails
      // without an answer, and the reason to ask again.
      if (
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === 'TimeoutError')
      ) {
        options.logger.warn(
          { executionId: report.executionId, err: error },
          `the control plane could not be reached with a ${kind}; sending it again`,
        );
        return false;
      }
      throw error;
    }
  };

  const deliver = async (
    kind: ReportKind,
    report: UsageReport | ProviderRefusalReport,
    callId?: string,
  ): Promise<void> => {
    for (
      let attempt = 1;
      !(await tryOnce(kind, report, callId));
      attempt += 1
    ) {
      await new Promise((resolve) => {
        setTimeout(
          resolve,
          backoffMs * Math.min(attempt, LONGEST_WAIT_IN_BACKOFFS),
        );
      });
    }
  };

  /** Resolves once the report is taken or refused, and never rejects. */
  const post = (
    kind: ReportKind,
    report: UsageReport | ProviderRefusalReport,
    callId?: string,
  ): Promise<void> => {
    pending += 1;
    return deliver(kind, report, callId)
      .catch((error: unknown) => {
        // Not a failure to deliver -- those are retried above -- but one
        // nothing expected. It is this report's, and never the process's.
        options.logger.error(
          { executionId: report.executionId, err: error },
          `a ${kind} failed`,
        );
        reportFailure(error, report.executionId);
      })
      .finally(() => {
        pending -= 1;
        if (pending === 0) whenSettled?.();
      });
  };

  return {
    send(report, callId = randomUUID()) {
      void post('usage report', report, callId);
    },
    sendRefusal: (report) => post('provider refusal report', report),
    pending: () => pending,
    settled: () =>
      pending === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            whenSettled = resolve;
          }),
  };
}
