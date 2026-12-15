import { createHash } from 'node:crypto';
import { getServers } from 'node:dns';
import { lookup as systemLookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import type {
  AgentReadinessReadingStep,
  Observation,
} from '@agentrail/readiness-contracts';
import { ResolverConfigurationError, SiteFailureError } from './errors.js';
import type { UrlPolicy } from './url-policy.js';
import { honestUserAgents, type UserAgentPolicy } from './user-agents.js';

/** Every outside call has a bounded wait: performance.md. */
export const HTTP_TIMEOUT_MS = 15_000;
export const PAGE_LOAD_TIMEOUT_MS = 30_000;
export const DNS_TIMEOUT_MS = 5_000;
/**
 * How long closing Chrome is waited for before the caller stops waiting
 * (Chrome is its child process and ends when it exits). It leaves room in the
 * caller's grace period after the deadline for writing what the scan saw.
 */
export const BROWSER_CLOSE_TIMEOUT_MS = 10_000;

/**
 * The network the scan reaches sites through over HTTP. The hosted collector
 * uses Node's own behind its firewall (`productionNetwork`); a scan on the
 * user's machine checks every address it connects to (`guardedNetwork`), and
 * `collectSite` refuses it any other; a test of a hosted scan replays
 * captured responses by handing in its own. Chrome does not read through it.
 */
export interface Network {
  fetch: typeof fetch;
  /** Every address a hostname resolves to. */
  lookup: (hostname: string) => Promise<readonly string[]>;
  /** The resolver DNS wire queries are sent to. */
  dnsServer: { address: string; port: number };
}

export interface CollectionContext {
  readonly scanId: string;
  readonly referenceTime: string;
  /** Collection stops at this instant (epoch ms) and keeps what it has. */
  readonly deadlineAt: number;
  /** Aborts at the deadline, or when the collector is asked to stop. */
  readonly signal: AbortSignal;
  readonly network: Network;
  /** Which URLs and addresses the scan may reach. */
  readonly urlPolicy: UrlPolicy;
  /** Who the scan says it is. */
  readonly userAgents: UserAgentPolicy;
  readonly pageConcurrency: number;
  /** A new ordinal for each capture, so every evidence ID is distinct. */
  readonly nextOrdinal: () => number;
  /** Keeps an observation the moment it is captured. */
  readonly record: (observation: Observation) => void;
  /**
   * Says a part of the read has begun, as it begins. Silent once the
   * deadline or a stop has ended the read: what follows reads nothing.
   */
  readonly stage: (step: AgentReadinessReadingStep) => void;
}

/** Records a new observation and hands it back unchanged. */
export function captured<T extends Observation>(
  context: CollectionContext,
  observation: T,
): T {
  context.record(observation);
  return observation;
}

/**
 * The resolver the system is configured with: the first server Node's own
 * resolver reads from the platform (`dns.getServers()`, which covers Windows
 * and hosts without /etc/resolv.conf), else the first nameserver in
 * /etc/resolv.conf.
 */
export function systemResolver(): { address: string; port: number } {
  return pickResolver(getServers(), readResolvConf);
}

/**
 * The first usable server among `servers` (as `dns.getServers()` writes them:
 * `192.0.2.1`, `192.0.2.1:5353`, `::1` or `[::1]:5353`), else the first
 * nameserver in the resolv.conf text, read only when no server is usable.
 */
export function pickResolver(
  servers: readonly string[],
  resolvConf: () => string | null,
): { address: string; port: number } {
  for (const entry of servers) {
    const server = parseServer(entry);
    if (server) return server;
  }
  const text = resolvConf();
  const resolver =
    text === null ? undefined : /^nameserver\s+(\S+)/m.exec(text)?.[1];
  if (!resolver)
    throw new ResolverConfigurationError(
      text === null
        ? 'Finding the DNS resolver failed: the system names no DNS server and /etc/resolv.conf does not exist'
        : 'Finding the DNS resolver failed: the system names no DNS server and /etc/resolv.conf names no nameserver',
    );
  return { address: resolver, port: 53 };
}

function parseServer(entry: string): { address: string; port: number } | null {
  if (isIP(entry)) return { address: entry, port: 53 };
  const withPort = /^\[([^\]]+)\]:(\d+)$|^([^:]+):(\d+)$/.exec(entry);
  const address = withPort?.[1] ?? withPort?.[3];
  const port = Number(withPort?.[2] ?? withPort?.[4]);
  return address && isIP(address) && port > 0 && port < 65_536
    ? { address, port }
    : null;
}

/** /etc/resolv.conf's text, or null on a host that has none (Windows). */
function readResolvConf(): string | null {
  try {
    return readFileSync('/etc/resolv.conf', 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
}

export function productionNetwork(): Network {
  return {
    fetch,
    lookup: async (hostname) =>
      (await systemLookup(hostname, { all: true })).map((a) => a.address),
    dnsServer: systemResolver(),
  };
}

export function createContext(input: {
  scanId: string;
  referenceTime: string;
  deadlineAt: number;
  pageConcurrency: number;
  network: Network;
  urlPolicy: UrlPolicy;
  /** Defaults to naming the probe (`honestUserAgents`). */
  userAgents?: UserAgentPolicy;
  record: (observation: Observation) => void;
  stage: (step: AgentReadinessReadingStep) => void;
  stopSignal?: AbortSignal;
}): CollectionContext {
  const deadline = AbortSignal.timeout(
    Math.max(0, input.deadlineAt - Date.now()),
  );
  const signal = input.stopSignal
    ? AbortSignal.any([deadline, input.stopSignal])
    : deadline;
  let ordinal = 0;
  return Object.freeze({
    scanId: input.scanId,
    referenceTime: input.referenceTime,
    deadlineAt: input.deadlineAt,
    signal,
    network: input.network,
    urlPolicy: input.urlPolicy,
    userAgents: input.userAgents ?? honestUserAgents(),
    pageConcurrency: input.pageConcurrency,
    nextOrdinal: () => ++ordinal,
    record: input.record,
    stage: (step: AgentReadinessReadingStep) => {
      if (!signal.aborted) input.stage(step);
    },
  });
}

/** One outside call: its own timeout, and the collection's deadline. */
export function operation(context: CollectionContext, timeoutMs: number) {
  return AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]);
}

/**
 * Why the read stopped, told by the signal first: its deadline timer aborts
 * with a TimeoutError (and can fire a moment before the clock reaches
 * `deadlineAt`), a stop with any other reason, which stays a cancellation
 * even once the clock passes the deadline. A read not yet aborted has run
 * out of time once the clock reaches the deadline.
 */
export function stopReason(context: CollectionContext): string | null {
  if (context.signal.aborted)
    return context.signal.reason instanceof DOMException &&
      context.signal.reason.name === 'TimeoutError'
      ? 'collection.deadline_exhausted'
      : 'collection.cancelled';
  return Date.now() >= context.deadlineAt
    ? 'collection.deadline_exhausted'
    : null;
}

export function captureId(
  context: CollectionContext,
  identity: string,
  ordinal: number,
): string {
  return createHash('sha256')
    .update(JSON.stringify([context.scanId, identity, ordinal]))
    .digest('hex');
}

const socketErrorReasons: Readonly<Record<string, string>> = {
  ECONNRESET: 'connection_reset',
  EPIPE: 'connection_reset',
  UND_ERR_SOCKET: 'connection_reset',
  ERR_STREAM_PREMATURE_CLOSE: 'connection_reset',
  ECONNREFUSED: 'connection_refused',
  ENETUNREACH: 'connection_unreachable',
  EHOSTUNREACH: 'connection_unreachable',
  ENOTFOUND: 'name_not_found',
  EAI_AGAIN: 'name_not_found',
  ETIMEDOUT: 'timeout',
  UND_ERR_CONNECT_TIMEOUT: 'timeout',
  UND_ERR_HEADERS_TIMEOUT: 'timeout',
  UND_ERR_BODY_TIMEOUT: 'timeout',
};

/**
 * The cause of a failed network operation in the collector's words: the
 * deadline, a timeout, the socket's own code, or a reason the collector named.
 * Anything that is not a network failure (a bug, a full disk) is not the
 * site's doing, and is thrown on rather than recorded against the site.
 */
export function errorReason(
  error: unknown,
  context: CollectionContext,
  transport: 'http' | 'dns' = 'http',
): string {
  const stopped = stopReason(context);
  if (stopped) return stopped;
  if (!(error instanceof Error)) throw error;
  if (error instanceof SiteFailureError) return error.reason;
  // A connection the URL policy refused (`guardedNetwork`) fails the fetch
  // with the refusal as its cause.
  if (error.cause instanceof SiteFailureError) return error.cause.reason;
  if (
    error.name === 'TimeoutError' ||
    // A socket given a signal aborts with the signal's reason as its cause.
    (error.name === 'AbortError' &&
      error.cause instanceof Error &&
      error.cause.name === 'TimeoutError')
  )
    return `${transport}.timeout`;
  const code = networkCode(error);
  if (code === undefined) throw error;
  if (
    /^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_)/.test(
      code,
    )
  )
    return 'http.tls_error';
  const reason = socketErrorReasons[code];
  return reason ? `${transport}.${reason}` : 'collection.network_error';
}

/**
 * The system's code for a network failure, '' when it has none, or undefined
 * when the error is not one. fetch reports every network failure as a
 * TypeError ('fetch failed', or 'terminated' mid-body) with the cause
 * attached; a resolver or socket error carries the system call it failed in.
 */
function networkCode(error: Error): string | undefined {
  const cause = error.cause;
  if (
    error instanceof TypeError &&
    (error.message === 'fetch failed' || error.message === 'terminated')
  )
    return cause instanceof Error && 'code' in cause ? String(cause.code) : '';
  return 'syscall' in error && 'code' in error ? String(error.code) : undefined;
}

export function failureState(reason: string): Observation['state'] {
  return reason.startsWith('destination.')
    ? 'blocked'
    : reason.includes('exhausted') || reason === 'collection.cancelled'
      ? 'truncated'
      : 'error';
}

export type { MetadataOperation } from '@agentrail/agent-readiness';
export interface MetadataInput {
  operation: import('@agentrail/agent-readiness').MetadataOperation;
  url: string;
  surfaceIds: readonly string[];
  sourceObservationId: string;
  contextUrl: string;
  expectedIdentifier: string | null;
  advertised: boolean;
  discoveryHint?: 'legacy-ai-catalog' | 'legacy-server-card';
  /** The media type the advertising link declared, as the site wrote it. */
  declaredType?: string;
}
