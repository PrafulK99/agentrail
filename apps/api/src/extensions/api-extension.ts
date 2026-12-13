import type { BlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime } from '@agentrail/db';
import type { FastifyInstance } from 'fastify';
import type { Inngest, InngestFunction } from 'inngest';
import type { ZodObject } from 'zod';

import type { RawStoreReader } from '../adapters/raw-store/index.js';
import type { AgentAccessService } from '../modules/agent-access/index.js';
import type { AgentJourneyServices } from '../modules/agent-journeys/index.js';
import type { ReadinessModuleOptions } from '../modules/agent-readiness/index.js';
import type { ExtensionTool } from '../modules/agent-tools/registry.js';
import type { AgentToolServices } from '../modules/agent-tools/tool-kit.js';
import type {
  AttemptKinds,
  AttemptService,
} from '../modules/brand-vaults/index.js';
import type { BrandVaultRunCanceller } from '../modules/auth-sync-operations/index.js';
import type { JourneyIngestService } from '../modules/journey-ingest/index.js';
import type { CaptureObserver } from '../ports/capture-observer.js';
import type { JourneysService } from '../modules/journey-linking/index.js';
import type { NotificationService } from '../modules/notifications/service.js';
import type {
  AuthTenantDependencies,
  SimulationsRouteOptions,
} from '../modules/routes.js';
import type { SlackAlerts } from '../modules/journey-alerts/index.js';
import type { Telemetry } from '../observability/reporter.js';
import type { ApiConfig } from '../plugins/config.js';
import type { ExtensionOpenapi } from '../plugins/openapi.js';
import type { RolePlan } from '../roles.js';
import type { AddressResolver } from '../ports/address-resolver.js';
import type { QueueBacklogProbe } from '../ports/queue-backlog-probe.js';
import type { CaptureRouting } from '../ports/capture-routing.js';
import type { ExecutionQuotaPort } from '../ports/execution-quota.js';
import type { IdentityMirror } from '../ports/external-auth.js';
import type { LinkingEngine } from '../ports/linking-engine.js';
import type { RawClickHouseClient } from '../ports/raw-clickhouse.js';
import type {
  RawPipelineExtension,
  RawPipelineSettings,
} from '../ports/raw-pipeline.js';
import type { SettledJourneyReader } from '../ports/settled-journey-reader.js';
import type { AccountObserver } from '../ports/account-observer.js';

/**
 * Where an extension's routes are registered: the role's route plan.
 * Extensions register only where a role serves every route module.
 */
export type ApiRouteScope = Extract<RolePlan['routes'], 'ordinary'>;

/**
 * The migrations an extension's own tables need, beside Core's: each by its
 * name, in the shape Core's migrator reads.
 */
export interface MigrationSource {
  getMigrations(): Promise<Record<string, unknown>>;
}

/** Decides where a workspace's accepted capture goes. */
export type CaptureRoutingAdapter = CaptureRouting;

/** The outside identity provider's event stream and webhooks. */
export type IdentityMirrorHooks = IdentityMirror;

/** One tool an extension adds to the catalog, with what answers it. */
export type RegisteredTool = ExtensionTool;

/**
 * The services Core's own tools act through, which an extension's reuse,
 * and the database and settings an extension builds its own services from.
 */
export type ApiToolServices = AgentToolServices & {
  readonly database: DatabaseRuntime['db'];
  readonly config: ApiConfig;
  readonly now: (() => Date) | undefined;
};

/** A GitHub repository a push or branch change named, in its workspace. */
export interface WebhookRepositoryScope {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly repositoryId: number;
}

/**
 * Where an extension claims the vendors' webhook events it acts on. Core
 * hands a repository's push to the hosting events only when an extension
 * claims that repository.
 */
export interface WebhookDispatcher {
  claimRepositoryPushes(
    claim: (
      scope: WebhookRepositoryScope,
      database: DatabaseRuntime['db'],
    ) => Promise<boolean>,
  ): void;
}

/**
 * What an application built once and its routes share, handed to an
 * extension's routes. Every field is what Core itself built for its own
 * routes: an extension never builds a second copy of a Core service.
 */
export interface ApiServices {
  readonly config: ApiConfig;
  readonly inngest: Inngest;
  readonly telemetry: Telemetry;
  readonly authTenant: AuthTenantDependencies;
  readonly now: (() => Date) | undefined;
  readonly addressResolver: AddressResolver;
  /** How far behind the raw capture queue is; none behind without one. */
  readonly queueBacklog: QueueBacklogProbe;
  readonly rawReader: RawStoreReader | undefined;
  readonly rawPipeline: RawPipelineSettings;
  readonly rawPipelineAdminRoutes:
    RawPipelineExtension['adminRoutes'] | undefined;
  /** Present where simulations run. */
  readonly simulations: SimulationsRouteOptions | undefined;
  /** Present where readiness runs. */
  readonly readiness: ReadinessModuleOptions | undefined;
  readonly agentJourneys: AgentJourneyServices | undefined;
  readonly agentAccess: AgentAccessService;
  readonly notifications: NotificationService;
  readonly customerJourneys: JourneysService;
  /** The collector's service: how a server secret key names its source. */
  readonly journeyIngest: JourneyIngestService;
  readonly cancelBrandVaultRuns: BrandVaultRunCanceller | undefined;
  /** Present where brand discovery's settings are set. */
  readonly brandAttempts:
    | {
        readonly attempts: AttemptService;
        readonly kinds: AttemptKinds;
        readonly marginMs: number;
        /** The simulations' record store, where attempt records are. */
        readonly store: BlobStore;
      }
    | undefined;
}

/** What an extension's background jobs run with. */
export interface ApiJobContext {
  readonly config: ApiConfig;
  readonly inngest: Inngest;
  readonly database: DatabaseRuntime['db'];
  readonly telemetry: Telemetry;
  /** Logs and reports a failure without changing the outcome it followed. */
  readonly reportFailure: (error: Error) => void;
  readonly now: (() => Date) | undefined;
  readonly addressResolver: AddressResolver;
  /** How far behind the raw capture queue is; none behind without one. */
  readonly queueBacklog: QueueBacklogProbe;
  /** Where simulations run, the runner's wake-up and record store. */
  readonly simulations:
    | {
        readonly wakeRunner: (() => Promise<void>) | undefined;
        readonly store: SimulationsRouteOptions['runtime']['store'];
        readonly recordStorageProfile: string;
      }
    | undefined;
  readonly rawReaders: {
    readonly linker: RawClickHouseClient | undefined;
    readonly dashboard: RawStoreReader | undefined;
    readonly maintain?: RawClickHouseClient | undefined;
  };
  /** Journey alerts' Slack messages, where the Slack app is configured. */
  readonly slack: SlackAlerts | undefined;
  /**
   * True when the caller supplied an explicit `inngestFunctions` list; an
   * extension may restrict itself to jobs that must still be appended (such as
   * capture observer) instead of registering every background job.
   */
  readonly explicitInngestFunctions?: boolean;
}

/** What capture's capture observer part is composed from, once per application. */
export interface CaptureObserverContext {
  readonly config: ApiConfig;
  readonly database: DatabaseRuntime['db'];
  readonly inngest: Inngest;
  readonly rawReader: RawStoreReader | undefined;
  readonly addressResolver: AddressResolver;
  readonly reportFailure: (error: Error) => void;
}

/** What an extension adds to capture and to sign-in's own checkpoints. */
export interface CaptureObserverComposition {
  readonly capture?: CaptureObserver;
  /** Agentrail's own flows, observed by its own checkpoint. */
  readonly dogfood?: AccountObserver;
}

/**
 * A product built on Core: the hosted product's routes, jobs and agent
 * tools, and the ports where its behaviour replaces Core's. `buildApp`
 * composes each one; Core runs with none. Per application, `buildApp` calls
 * `webhooks` first, then `captureObserver`, then `jobs`, then `tools`, then
 * `registerRoutes`: an extension that shares state between them builds it
 * in the first it is called by.
 */
export interface ApiExtension {
  readonly id: string;
  /** Additional public unversioned paths and security schemes for OpenAPI. */
  readonly databaseHooks?: import('../ports/database-hooks.js').DatabaseHooks;
  readonly openapi?: ExtensionOpenapi;
  /**
   * The environment settings the extension reads. Not read by Core yet: an
   * extension that sets it is refused until Core parses it.
   */
  readonly configSchema?: ZodObject;
  /**
   * The extension's own migrations. Not run by Core yet: an extension that
   * sets them is refused until Core's migrator runs them.
   */
  readonly migrations?: MigrationSource;
  /**
   * Role plans the extension adds. Not read by Core yet: an extension that
   * sets them is refused until Core's roles can be extended.
   */
  readonly roles?: Readonly<Record<string, RolePlan>>;
  /** Registers the extension's routes, after Core's own, in `scope`. */
  registerRoutes?(
    scope: ApiRouteScope,
    app: FastifyInstance,
    services: ApiServices,
  ): Promise<void>;
  /** The extension's background jobs, served wherever the role runs Inngest. */
  jobs?(context: ApiJobContext): readonly InngestFunction.Like[];
  /** Tools the extension adds to the MCP server and Ask Agentrail. */
  tools?(services: ApiToolServices): readonly RegisteredTool[];
  /** Claims the vendors' webhook events the extension acts on. */
  webhooks?(dispatcher: WebhookDispatcher): void;
  /**
   * Where capture goes per raw pipeline mode, in place of Core's. Not read
   * by Core yet: an extension that sets it is refused until capture reads it.
   */
  readonly captureRouting?: CaptureRoutingAdapter;
  /**
   * The settled store the linker's prune checks rows against. Not read by
   * Core yet: an extension that sets it is refused until the linker reads it.
   */
  readonly settledJourneyReader?: SettledJourneyReader;
  /**
   * The identity provider's mirror. Not read by Core yet: sign-in hands its
   * mirror in through `externalAuthTenant`, so an extension that sets one
   * is refused.
   */
  readonly identityMirror?: IdentityMirrorHooks;
  /** How many runs each organization may start; Core's has no cap. */
  readonly quota?: ExecutionQuotaPort;
  /**
   * What the linking job links with, in place of Core's default
   * linker (`@agentrail/journey-linker`). One extension at most.
   */
  readonly linkingEngine?: LinkingEngine;
  /** Capture's capture observer part and Agentrail's own checkpoint. */
  captureObserver?(context: CaptureObserverContext): CaptureObserverComposition;
  /** Called in this process after a workspace deletion commits. */
  onWorkspaceDeleted?(scope: {
    readonly orgId: string;
    readonly workspaceId: string;
  }): void;
}
