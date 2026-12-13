import { ConfigurationError } from './errors/index.js';
import type { FastifyPluginAsync } from 'fastify';

import {
  healthRoutes,
  livenessRoutes,
  type LivenessRoutesOptions,
} from './modules/health/routes.js';
import { journeyCaptureRoutes } from './modules/journey-ingest/index.js';
import type { CaptureObserver } from './ports/capture-observer.js';
import type { JourneyLinkRequests } from './modules/journey-linking/index.js';
import { journeyIngestServiceOf } from './modules/routes.js';
import type { ArgusRole } from './plugins/config.js';
import { errorContractPlugin } from './plugins/error-contract.js';
import type { IpLocationLookup } from './ports/ip-location.js';
import type { PayloadStore } from './ports/payload-store.js';
import type { RawEventLog } from './ports/raw-event-log.js';

/**
 * What one role registers and starts. `buildApp` reads this and nothing else to decide.
 */
export interface RolePlan {
  /**
   * The routes it serves:
   * - `ordinary`, every route module, the collector's capture routes, its
   *   journey sources and browser script, and `/health` and `/ready`;
   * - `capture`, the collector's capture routes, `/health` and `/ready`;
   * - `health`, `/health` and `/ready`;
   * - `liveness`, `/health` alone.
   */
  readonly routes: 'ordinary' | 'capture' | 'health' | 'liveness';
  /** Serves `/api/inngest`, so Inngest runs every function here. */
  readonly inngest: boolean;
  /**
   * Builds the services the catalog's tools act through: for the MCP
   * server's tools, and to fill Ask Agentrail's answer job's handlers.
   */
  readonly agentTools: boolean;
  /** Runs the read-only linking observer (dev and prod only). */
  readonly linkingObserver: boolean;
  /**
   * Records the API's own agent traffic, and its shadow capture, to its own
   * loopback capture routes. Only a role serving the routes recorded does.
   */
  readonly recordsJourneys: boolean;
  /** Consumes the raw-event queue, where it is configured: the ingest worker. */
  readonly rawConsumer: boolean;
}

const ROLE_PLANS: Readonly<Partial<Record<ArgusRole, RolePlan>>> = {
  // Every role in one process: a developer machine, and each deployed
  // environment until its roles are split.
  all: {
    routes: 'ordinary',
    inngest: true,
    agentTools: true,
    linkingObserver: true,
    recordsJourneys: true,
    rawConsumer: false,
  },
  // Keeps the capture routes for its own recorders, which send to its own
  // process, and so the load balancer can send it everything again.
  web: {
    routes: 'ordinary',
    inngest: false,
    agentTools: true,
    linkingObserver: false,
    recordsJourneys: true,
    rawConsumer: false,
  },
  ingest: {
    routes: 'capture',
    inngest: false,
    agentTools: false,
    linkingObserver: false,
    recordsJourneys: false,
    rawConsumer: false,
  },
  // Answers Ask Agentrail's jobs, so it needs the catalog's handlers without
  // serving any route that would otherwise build them.
  worker: {
    routes: 'health',
    inngest: true,
    agentTools: true,
    linkingObserver: true,
    recordsJourneys: false,
    rawConsumer: false,
  },
  // The queue's consumer, and a liveness check of its own loop. With no
  // queue configured it consumes nothing and answers healthy.
  'ingest-worker': {
    routes: 'liveness',
    inngest: false,
    agentTools: false,
    linkingObserver: false,
    recordsJourneys: false,
    rawConsumer: true,
  },
};

export function rolePlanOf(role: ArgusRole): RolePlan {
  const plan = ROLE_PLANS[role];
  if (!plan)
    throw new ConfigurationError(`No route plan registered for ${role}`);
  return plan;
}

export interface CaptureRoutesOptions {
  readonly rawIngestTasks: number;
  readonly writeSessionSource?: boolean;
  readonly now: (() => Date) | undefined;
  readonly journeyLinkRequests: JourneyLinkRequests;
  readonly locateAddress: IpLocationLookup;
  readonly payloadStore: PayloadStore;
  /** The raw-event queue, where `RAW_QUEUE_*` is set. */
  readonly rawEvents: RawEventLog | undefined;
  /** What an extension adds to capture, where an extension adds it. */
  readonly observer: CaptureObserver | undefined;
}

/**
 * The `ingest` role's routes: what journey sources send to, and its health
 * checks. Nothing here reads a person's session, so the role registers no
 * authentication.
 */
export const captureRoutes: FastifyPluginAsync<CaptureRoutesOptions> = async (
  app,
  options,
) => {
  await app.register(errorContractPlugin);
  await app.register(healthRoutes);
  await app.register(journeyCaptureRoutes, {
    rawIngestTasks: options.rawIngestTasks,
    ...(options.observer?.schemas ? { schemas: options.observer.schemas } : {}),
    ...(options.observer?.sourcePolicy
      ? { sourcePolicy: options.observer.sourcePolicy }
      : {}),
    ...(options.observer?.extraOtlpComponents
      ? { extraOtlpComponents: options.observer.extraOtlpComponents }
      : {}),
    ...(options.observer?.prepareOtlp
      ? { collectOtlpSpanAttributes: true }
      : {}),
    ingest: journeyIngestServiceOf(
      app,
      options.now,
      options.journeyLinkRequests,
      options.locateAddress,
      options.payloadStore,
      options.rawEvents,
      options.observer,
      options.writeSessionSource === true,
    ),
  });
};

/** The `worker` role's routes beside `/api/inngest`: its health checks. */
export const healthOnlyRoutes: FastifyPluginAsync = async (app) => {
  await app.register(errorContractPlugin);
  await app.register(healthRoutes);
};

/**
 * The `ingest-worker` role's one route. Never `/ready`: an outage of what it
 * writes to must not make ECS replace every task at once. With a consumer
 * running it answers 503 only once a flush step has been stuck.
 */
export const livenessOnlyRoutes: FastifyPluginAsync<
  LivenessRoutesOptions
> = async (app, options) => {
  await app.register(errorContractPlugin);
  await app.register(livenessRoutes, options);
};
