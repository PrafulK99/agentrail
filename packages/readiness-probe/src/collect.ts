import { randomUUID } from 'node:crypto';
import {
  agentReadinessCaptureBundleSchema,
  type AgentReadinessReadingStep,
  type CaptureBundle,
  type Observation,
  type Surface,
} from '@agentrail/readiness-contracts';
import { collectAudit } from './audit.js';
import type { RenderPage } from './crawl.js';
import { NetworkRequiredError, UnguardedConnectionError } from './errors.js';
import { checksAtSocket, guardedNetwork } from './network.js';
import {
  createContext,
  stopReason,
  type CollectionContext,
  type Network,
} from './types.js';
import { PROBE_VERSION, type UserAgentPolicy } from './user-agents.js';
import type { UrlPolicy } from './url-policy.js';

/** What this probe is, recorded with every bundle it collects. */
export const PROBE_COLLECTION_VERSION = `agentrail-readiness-probe-${PROBE_VERSION}`;

/**
 * One scan read into memory: the bundle the engine scores (`scoreScan`), and
 * how far the read got before it ended, stopped or ran out of time. Without
 * a `renderer` no page is opened in Chrome: the checks that need Chrome have
 * no read, and leave the score.
 *
 * A local scan (`urlPolicy.mode === 'local'`) checks every address at the
 * socket: its network defaults to `guardedNetwork(urlPolicy)`, and any other
 * network (Node's own, or one guarding another policy) is refused.
 */
export async function collectSite(input: {
  surfaces: readonly Surface[];
  /** Reading stops at this instant (epoch ms) and keeps what it has. */
  deadlineAt: number;
  /** Required for a hosted scan; a local scan defaults to `guardedNetwork(urlPolicy)`. */
  network?: Network;
  urlPolicy: UrlPolicy;
  /** Defaults to naming the probe (`honestUserAgents`). */
  userAgents?: UserAgentPolicy;
  pageConcurrency?: number;
  stopSignal?: AbortSignal;
  stage?: (step: AgentReadinessReadingStep) => void;
  renderer?: (context: CollectionContext) => {
    render: RenderPage;
    close: () => Promise<void>;
  };
}): Promise<{
  bundle: CaptureBundle;
  coverage: 'done' | 'stopped' | 'budget_ran_out';
}> {
  const network = scanNetwork(input.urlPolicy, input.network);
  const referenceTime = new Date().toISOString();
  const context = createContext({
    scanId: randomUUID(),
    referenceTime,
    deadlineAt: input.deadlineAt,
    pageConcurrency: input.pageConcurrency ?? 4,
    network,
    urlPolicy: input.urlPolicy,
    ...(input.userAgents ? { userAgents: input.userAgents } : {}),
    ...(input.stopSignal ? { stopSignal: input.stopSignal } : {}),
    record: () => undefined,
    stage: input.stage ?? (() => undefined),
  });
  const renderer = input.renderer?.(context);
  let observations: readonly Observation[];
  try {
    observations = await collectAudit(
      input.surfaces,
      context,
      renderer?.render,
    );
  } finally {
    await renderer?.close();
  }
  const stopped = stopReason(context);
  return {
    bundle: agentReadinessCaptureBundleSchema.parse({
      schemaVersion: 1,
      collectionVersion: PROBE_COLLECTION_VERSION,
      referenceTime,
      surfaces: input.surfaces,
      observations,
    }),
    coverage:
      stopped === 'collection.cancelled'
        ? 'stopped'
        : stopped
          ? 'budget_ran_out'
          : 'done',
  };
}

/** The network a scan reads through: a local scan's checks the policy at the socket. */
function scanNetwork(policy: UrlPolicy, network: Network | undefined): Network {
  if (policy.mode === 'local') {
    if (network === undefined) return guardedNetwork(policy);
    if (!checksAtSocket(network, policy))
      throw new UnguardedConnectionError(
        "Starting a local scan failed: its network does not check this scan's URL policy at the socket. Pass guardedNetwork(urlPolicy), or no network.",
      );
    return network;
  }
  if (network === undefined)
    throw new NetworkRequiredError(
      'Starting a hosted scan failed: it names no network. Pass the one behind its firewall (productionNetwork).',
    );
  return network;
}
