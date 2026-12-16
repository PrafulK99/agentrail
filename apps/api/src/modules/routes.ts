import type { RawStoreReader } from '../adapters/raw-store/index.js';
import type { SpendAttribution } from '../ports/model-spend.js';
import type { SetupGenerationModel } from '../ports/setup-generation.js';
import { auditWriter } from '../audit/audit-writer.js';
import { createSimulationTestsService } from './simulation-tests/index.js';
import {
  createPluginRegistryService,
  createPerformanceReadService,
  pluginPerformanceModule,
} from './plugin-performance/index.js';
import {
  connectorUsageModule,
  createConnectorUsageService,
} from './connector-usage/index.js';
import { simulationAnalyticsRoutes } from './simulation-analytics/index.js';
import {
  recommendationModule,
  createRecommendationReadService,
  createRecommendationTestService,
} from './recommendations/index.js';
import { settingsOverviewModule } from './settings-overview/index.js';
import {
  createPrCheckReadService,
  prCheckRoutes,
  type PrCheckReadService,
} from './pr-checks/index.js';
import type { WrapJourneyTool } from '../ports/backend-journey-recorder.js';
import type { AgentSetup } from '@agentrail/contracts';
import {
  agentToolAnalyticsRoutes,
  createAgentToolAnalyticsService,
} from './agent-tool-analytics/index.js';
import type { GithubPullRequests } from '../ports/integration-vendor.js';
import type { PayloadStore } from '../ports/payload-store.js';
import type { RawEventLog } from '../ports/raw-event-log.js';
import type {
  RawPipelineExtension,
  RawPipelineSettings,
} from '../ports/raw-pipeline.js';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import {
  integrationModule,
  integrationWebhookModule,
  type IntegrationEventPublisher,
  type IntegrationService,
} from './integrations/index.js';
import type { IntegrationWebhookService } from './integrations/webhooks/index.js';
import {
  sdkSetupModule,
  type SdkSetupLocalRuns,
  type SdkSetupModuleOptions,
} from './sdk-setup/index.js';

import { accessContextService } from '../access/access-context-service.js';
import { authenticationPlugin } from '../plugins/authentication.js';
import type {
  ExternalAuthAccessTokenVerifier,
  ExternalAuthAgentCredentialValidator,
} from '../ports/external-auth-access-token.js';
import type {
  IdentityDirectory,
  IdentityMirror,
} from '../ports/external-auth.js';
import { localAuthModule } from './local-auth/index.js';
import type { LocalAuthService } from './local-auth/service.js';
import type { InvitationNotifier } from '../ports/invitation-notifier.js';
import { healthRoutes } from './health/routes.js';
import { createIdentityService, identityModule } from './identity/index.js';
import {
  createOrganizationService,
  organizationModule,
} from './organizations/index.js';
import {
  createOrganizationSwitchService,
  organizationSwitchModule,
} from './organization-switches/index.js';
import { productTourModule } from './product-tour/index.js';
import { createWorkspaceService, workspaceModule } from './workspaces/index.js';
import {
  accessRoutes,
  attemptInternalRoutes,
  captureInternalRoutes,
  type CaptureSandboxService,
  gettingInInternalRoutes,
  type GettingInService,
  brandVaultModule,
  createBrandVaultService,
  type AttemptService,
  attemptsRequestedEvent,
  type AttemptsRequestedPublisher,
  type GettingInRequestedPublisher,
  type ResearchRequestedPublisher,
  type SnapshotReader,
} from './brand-vaults/index.js';
import {
  createGetStartedService,
  getStartedModule,
} from './get-started/index.js';
import { createStarterService, starterModule } from './repositories/index.js';
import { createTagService, tagModule } from './tags/index.js';
import {
  createTestCredentialService,
  testCredentialModule,
} from './simulation-credentials/index.js';
import {
  createProviderCredentialService,
  providerCredentialModule,
  type ProviderCredentialService,
} from './provider-credentials/index.js';
import {
  createScenarioManagementService,
  type ScenarioManagementService,
  scenarioModule,
} from './scenarios/index.js';
import {
  createWorkflowManagementService,
  workflowModule,
  type WorkflowRequestPublisher,
} from './workflows/index.js';
import { createTopicService, topicModule } from './topics/index.js';
import { apiKeyModule, createApiKeyService } from './api-keys/index.js';
import {
  createCustomerApiService,
  customerApiModule,
} from './customer-api/index.js';
import { errorContractPlugin } from '../plugins/error-contract.js';
import {
  createInvitationService,
  invitationModule,
} from './invitations/index.js';
import {
  createMembershipService,
  membershipModule,
} from './memberships/index.js';
import {
  authEventModule,
  createAuthEventService,
  type AuthEventPublisher,
  type AuthEventService,
} from './auth-events/index.js';
import {
  authSyncOperationModule,
  createAuthSyncOperationPollingService,
  type BrandVaultRunCanceller,
} from './auth-sync-operations/index.js';
import {
  agentAuthModule,
  createAgentAuthService,
  createAgentCredentialSecurityFacts,
  type AgentAuthServiceConfig,
} from './agent-auth/index.js';
import {
  createSimulationServices,
  executionQuotaRoutes,
  simulationModule,
  type SimulationModuleOptions,
  type SimulationRuntime,
  type SimulationServices,
} from './simulations/index.js';
import {
  createSimulationPersonaService,
  simulationPersonaModule,
  type SimulationPersonaModuleOptions,
} from './simulation-persona/index.js';
import {
  clientMetadataUrlOf,
  connectorInspectionModule,
  createConnectorInspectionService,
} from './connector-inspections/index.js';
import {
  createReadinessServices,
  readinessModule,
  type ReadinessModuleOptions,
  type ReadinessServices,
} from './agent-readiness/index.js';
import {
  agentAccessModule,
  createAgentAccessService,
  type AgentAccessService,
} from './agent-access/index.js';
import {
  connectedAppAuthModule,
  createConnectService,
  createOrganizationSwitchPolicy,
  createRecordStore,
  ticketKeyOf,
} from './connected-app-auth/index.js';
import { createConnectedAppAuthServer } from '../adapters/oauth-server/provider.js';
import type { ConnectedAppAuthServer } from '../ports/connected-app-auth-server.js';
import { translateDatabaseError } from '../errors/database-error.js';
import { InvariantViolationError } from '../errors/index.js';
import { agentToolsModule } from './agent-tools/index.js';
import { agentTools } from './agent-tools/catalog.js';
import type { AgentTool } from './agent-tools/definition.js';
import type { AgentToolRegistry } from './agent-tools/registry.js';
import { createCardFacts } from './ask-agentrail/card-facts.js';
import type { AgentToolServices } from './agent-tools/tool-kit.js';
import {
  askAgentrailModule,
  createAskAgentrailService,
  type AnswerRequests,
  type PricedModel,
  type RealtimeTokens,
  type ToolHandlerSlot,
} from './ask-agentrail/index.js';
import {
  journeyInternalRoutes,
  type AgentJourneyServices,
} from './agent-journeys/index.js';

import type {
  FeedbackConfig,
  OwnSignInServerConfig,
} from '../plugins/config.js';
import {
  createAgentrailReportService,
  createFeedbackProjectService,
  createFeedbackSubmissionService,
  feedbackModule,
} from './feedback/index.js';
import {
  onboardingModule,
  type OnboardingService,
} from './onboarding/index.js';
import type { AccountObserver } from '../ports/account-observer.js';
import type { CaptureObserver } from '../ports/capture-observer.js';
import type { ExecutionQuotaPort } from '../ports/execution-quota.js';
import type { ApiExtension, ApiServices } from '../extensions/api-extension.js';
import {
  createJourneyIngestService,
  createJourneySourceService,
  journeyIngestModule,
  readBrowserScript,
  type JourneyIngestService,
} from './journey-ingest/index.js';
import {
  createJourneysService,
  journeysRoutes,
  type JourneyLinkRequests,
  type JourneysService,
} from './journey-linking/index.js';
import {
  createJourneyAlertsService,
  journeyAlertsRoutes,
} from './journey-alerts/index.js';
import type { NotificationService } from './notifications/service.js';
import type { AuthEmailPublisher } from './auth-emails/auth-email-events.js';
import type { IssuedAuthEmailReader } from '../ports/auth-email.js';
import type { SignupPublisher } from './identity/signup-events.js';
import type { SignupNoticeSender } from '../ports/signup-notice.js';
import { pipelineModeCaptureRouting } from '../adapters/raw-store/capture-routing.js';

export interface AuthTenantDependencies {
  accessTokenVerifier: ExternalAuthAccessTokenVerifier;
  agentCredentialValidator?: ExternalAuthAgentCredentialValidator;
  /**
   * The directory every identity service writes through: Core's own in
   * PostgreSQL, or the hosted product's WorkOS one. Named for the external
   * auth IDs the directory issues, which every identity table stores.
   */
  externalAuth: IdentityDirectory;
  /**
   * The outside provider's event stream and webhooks, where there is one
   * (the hosted product's WorkOS). Absent, no webhook route is registered.
   */
  identityMirror?: IdentityMirror;
  /** Core's own sign-in routes, where the directory is Core's own. */
  localAuth?: LocalAuthService;
  authEventPublisher?: AuthEventPublisher;
  authEventService?: AuthEventService;
  /**
   * Present where the API emails the codes and links WorkOS issues
   * (`AUTH_EMAIL_SENDER=customerio`): the webhook hands their events to
   * `publisher`, and the email function reads each code from `issued`.
   */
  authEmails?: {
    publisher: AuthEmailPublisher;
    issued: IssuedAuthEmailReader;
  };
  webhookBodyLimitBytes?: number;
  webhookHandoffTimeoutMs?: number;
  invitationNotifier?: InvitationNotifier;
  /**
   * Present where new sign-ups are posted to Slack
   * (`SIGNUP_SLACK_WEBHOOK_URL`): the bootstrap hands each new account to
   * `publisher`, and the sign-up function posts it with `sender`.
   */
  signups?: {
    publisher: SignupPublisher;
    sender: SignupNoticeSender;
  };
  now?: () => Date;
  agentAuth?: AgentAuthServiceConfig;
  /** Present when the MCP server is configured (WORKOS_MCP_*). */
  mcp?: {
    wrapJourneyTool?: WrapJourneyTool;
    resource: string;
    readOnlyResource: string;
    authorizationServer: string;
    allowedOrigins: readonly string[];
    /** The web app's origin, which the MCP server's views link to. */
    webAppUrl: string;
    /** Hosted deployments use --env. Core exposes its OAuth origin for --server. */
    cliEnvironment: 'prod' | 'dev' | null;
    /** The scope Agentrail's own sign-in server issues tokens with. */
    scope?: string;
    /** Agentrail's own sign-in server, in place of WorkOS AuthKit. */
    ownServer?: OwnSignInServerConfig;
    /**
     * Whether a self-registered public client may use the device flow, as a
     * CLI pointed at a self-hosted server registers itself.
     */
    registeredDeviceClients?: boolean;
  };
}

/** How a person connects an agent here; nothing where there is no MCP server. */
function agentSetupOf(mcp: AuthTenantDependencies['mcp']): AgentSetup {
  return mcp
    ? {
        mcpUrl: mcp.resource,
        readOnlyMcpUrl: mcp.readOnlyResource,
        cliEnvironment: mcp.cliEnvironment,
        ...(mcp.registeredDeviceClients
          ? { cliServer: mcp.authorizationServer }
          : {}),
      }
    : { mcpUrl: null, readOnlyMcpUrl: null, cliEnvironment: null };
}

/**
 * The definition modules: what a workspace says it wants measured. Registered
 * together so the root plugin stays under its complexity ceiling as the rest
 * of them arrive.
 */
function scenarioManagementFor(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  simulations: SimulationsRouteOptions | undefined,
  attempts: AttemptsRequestedPublisher,
) {
  return createScenarioManagementService({
    database: app.db,
    snapshots: simulations?.runtime.snapshots,
    // An Admin turning a held-out ask on asks discovery for its attempt.
    askTurnedOn: {
      askTurnedOn: (request) =>
        attempts.publish(
          attemptsRequestedEvent({ ...request, reason: 'ask_turned_on' }),
        ),
    },
    ...(authTenant.now ? { now: authTenant.now } : {}),
  });
}

function workflowManagementFor(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  simulations: SimulationsRouteOptions | undefined,
  publisher: WorkflowRequestPublisher,
  attempts: AttemptsRequestedPublisher,
  goalModelFor: RoutesOptions['workflowGoalModelFor'],
) {
  return createWorkflowManagementService({
    database: app.db,
    publisher,
    snapshots: simulations?.runtime.snapshots,
    attempts: {
      attemptRequested: (request) =>
        attempts.publish(attemptsRequestedEvent(request)),
    },
    ...(goalModelFor === undefined ? {} : { goalModelFor }),
    ...(authTenant.now ? { now: authTenant.now } : {}),
  });
}

async function registerDefinitions(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  research: ResearchRequestedPublisher | undefined,
  snapshots: SnapshotReader | undefined,
  wakeRunner: (() => Promise<void>) | undefined,
): Promise<void> {
  const reportFailure = (error: Error) => {
    app.reportFailure(error);
  };
  const brandVaultService = createBrandVaultService({
    wakeRunner,
    database: app.db,
    snapshots,
    research,
    reportFailure,
    ...(authTenant.now ? { now: authTenant.now } : {}),
  });
  await app.register(brandVaultModule, { brandVaultService });
  // The Get started checklist reads the Brand Vault's surfaces through the
  // same snapshot reader, and its research state with the vault's readers.
  await app.register(getStartedModule, {
    getStartedService: createGetStartedService({
      database: app.db,
      snapshots,
      ...(authTenant.now ? { now: authTenant.now } : {}),
    }),
  });
  await app.register(starterModule, {
    starterService: createStarterService({ database: app.db, wakeRunner }),
  });
  await app.register(tagModule, {
    tagService: createTagService({ database: app.db }),
  });
  await app.register(topicModule, {
    topicService: createTopicService({
      database: app.db,
      ...(authTenant.now ? { now: authTenant.now } : {}),
    }),
  });
}

async function registerFeedback(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  feedback: FeedbackConfig | undefined,
): Promise<void> {
  if (!feedback) return;
  const clock = authTenant.now ? { now: authTenant.now } : {};
  await app.register(feedbackModule, {
    projectService: createFeedbackProjectService({
      database: app.db,
      publicUrl: feedback.publicUrl,
      ...clock,
    }),
    submissionService: createFeedbackSubmissionService({
      database: app.db,
      publicUrl: feedback.publicUrl,
      ...clock,
    }),
    publicHost: feedback.host,
  });
}

/**
 * The collector's service, which every role serving the capture routes
 * builds the same way: `web` (and `all`) with the rest of the collector,
 * `ingest` alone.
 */
export function journeyIngestServiceOf(
  app: FastifyInstance,
  now: (() => Date) | undefined,
  linkRequests: JourneyLinkRequests,
  locateAddress: import('../ports/ip-location.js').IpLocationLookup,
  payloads: PayloadStore,
  rawEvents: RawEventLog | undefined,
  observer: CaptureObserver | undefined,
  writeSessionSource: boolean,
): JourneyIngestService {
  return createJourneyIngestService({
    database: app.db,
    payloads,
    linkRequests,
    routing: pipelineModeCaptureRouting,
    writeSessionSource,
    ...(rawEvents ? { rawEvents } : {}),
    ...(observer ? { observer } : {}),
    locateAddress,
    observeAccepted: (counts) => {
      app.log.info(
        {
          acceptedCalls: 1,
          acceptedEvents: counts.events.accepted,
          duplicateEvents: counts.events.duplicates,
          acceptedFrames: counts.behaviour.accepted,
          acceptedFingerprints: counts.fingerprints.accepted,
          acceptedSpans: counts.spans.accepted,
          acceptedLogs: counts.logs.accepted,
        },
        'journey capture accepted',
      );
    },
    observeNotification: (outcome) => {
      app.log.info(
        { outcome },
        outcome === 'attempted'
          ? 'journey linking notification started'
          : 'journey linking notification completed',
      );
    },
    // `raw.capture.enqueue_ms`: the API stack's metric filters
    // read this line. A failed send carries its error, every time, though
    // its report reaches Sentry at most once a minute per workspace.
    observeEnqueue: (enqueue) => {
      if (enqueue.outcome === 'sent')
        app.log.info(
          { outcome: enqueue.outcome, enqueueMs: enqueue.enqueueMs },
          'raw capture send finished',
        );
      else
        app.log.warn(
          {
            outcome: enqueue.outcome,
            enqueueMs: enqueue.enqueueMs,
            err: enqueue.error,
            awsCode: enqueue.awsCode,
            awsRequestId: enqueue.awsRequestId,
          },
          'raw capture send finished',
        );
    },
    // Queue-only capture's accepted calls: one line a call,
    // with its tenant for Logs Insights; metrics count it without one.
    observeQueued: (call) => {
      app.log.info({ ...call, acceptedCalls: 1 }, 'raw call accepted');
    },
    reportFailure: (error) => {
      app.reportFailure(error);
    },
    ...(now ? { now } : {}),
  });
}

/**
 * The collector, the journey sources that send to it, and the journeys it
 * links. Answers the collector's service, which an extension's routes reuse.
 */
async function registerJourneyIngest(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  linkRequests: JourneyLinkRequests,
  locateAddress: import('../ports/ip-location.js').IpLocationLookup,
  payloads: PayloadStore,
  rawEvents: RawEventLog | undefined,
  rawIngestTasks: number,
  customerJourneys: JourneysService,
  rawReader: RawStoreReader | undefined,
  captureObserver: CaptureObserver | undefined,
  writeSessionSource: boolean,
): Promise<JourneyIngestService> {
  const clock = authTenant.now ? { now: authTenant.now } : {};
  const ingest = journeyIngestServiceOf(
    app,
    authTenant.now,
    linkRequests,
    locateAddress,
    payloads,
    rawEvents,
    captureObserver,
    writeSessionSource,
  );
  await app.register(journeyIngestModule, {
    rawIngestTasks,
    ...(captureObserver?.schemas ? { schemas: captureObserver.schemas } : {}),
    ...(captureObserver?.sourcePolicy
      ? { sourcePolicy: captureObserver.sourcePolicy }
      : {}),
    ...(captureObserver?.extraOtlpComponents
      ? { extraOtlpComponents: captureObserver.extraOtlpComponents }
      : {}),
    ...(captureObserver?.prepareOtlp
      ? { collectOtlpSpanAttributes: true }
      : {}),
    ingest,
    sources: createJourneySourceService({ database: app.db, ...clock }),
    script: await readBrowserScript(),
  });
  await app.register(journeysRoutes, {
    journeys: customerJourneys,
  });
  await app.register(journeyAlertsRoutes, {
    alerts: createJourneyAlertsService({
      database: app.db,
      rawReader,
      ...clock,
    }),
  });
  await app.register(agentToolAnalyticsRoutes, {
    analytics: createAgentToolAnalyticsService({
      database: app.db,
      payloads,
      ...clock,
    }),
  });
  return ingest;
}

/**
 * Recommendations' reads, and Run test, Add more runs and Recheck where the
 * test engine can run: it reads the vault to launch runs and the runs'
 * records to count a Recheck.
 */
function recommendationServicesOf(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  simulations: SimulationsRouteOptions | undefined,
) {
  const clock = authTenant.now ? { now: authTenant.now } : {};
  const snapshots = simulations?.runtime.snapshots;
  const store = simulations?.runtime.store;
  if (simulations === undefined || snapshots === undefined || !store)
    return { service: createRecommendationReadService({ database: app.db }) };
  const tests = createSimulationTestsService({
    database: app.db,
    snapshots,
    audit: auditWriter,
    timeBudgetSeconds: simulations.settings.timeBudgetSeconds,
    ...clock,
  });
  return {
    service: createRecommendationReadService({
      database: app.db,
      tests,
      ...clock,
    }),
    tests: createRecommendationTestService({
      wakeRunner: simulations.settings.wakeRunner,
      database: app.db,
      snapshots,
      records: {
        database: app.db,
        store,
        storageProfile: simulations.settings.recordStorageProfile,
      },
      tests,
      ...clock,
    }),
  };
}

/**
 * PR checks' reads: the page, its agent tools and the drafted check file,
 * which reads the repository and recent runs' records where the GitHub App
 * and simulations both run.
 */
function prCheckReadServiceOf(
  app: FastifyInstance,
  simulations: SimulationsRouteOptions | undefined,
  prChecks: RoutesOptions['prChecks'],
): PrCheckReadService {
  const snapshots = simulations?.runtime.snapshots;
  const store = simulations?.runtime.store;
  return createPrCheckReadService({
    database: app.db,
    draft:
      prChecks === undefined ||
      simulations === undefined ||
      snapshots === undefined ||
      !store
        ? undefined
        : {
            github: prChecks.github,
            snapshots,
            records: {
              database: app.db,
              store,
              storageProfile: simulations.settings.recordStorageProfile,
            },
          },
  });
}

async function registerSimulations(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  options: SimulationsRouteOptions | undefined,
  brandDiscovery: RoutesOptions['brandDiscovery'],
): Promise<
  | (SimulationServices & {
      readonly providerCredentials: ProviderCredentialService;
    })
  | undefined
> {
  if (!options) return undefined;
  const withClock = {
    ...options.settings,
    ...(authTenant.now ? { now: authTenant.now } : {}),
  };
  const services = createSimulationServices(app, withClock, options.runtime);
  const persona = options.persona
    ? createSimulationPersonaService({
        database: app.db,
        ...options.persona.persona,
      })
    : undefined;
  await app.register(simulationModule, {
    ...withClock,
    services,
    runtime: options.runtime,
    ...(persona && options.persona
      ? {
          inspectionPersona: {
            answerPage: (page, signal, bounds) =>
              persona.answerPage(page, signal, bounds),
            deadlineMs: options.persona.deadlineMs,
          },
        }
      : {}),
  });
  await app.register(connectorInspectionModule, {
    inspections: createConnectorInspectionService({
      database: app.db,
      wakeRunner: options.settings.wakeRunner,
    }),
    clientMetadataUrl: clientMetadataUrlOf(options.settings.publicUrl),
  });
  await app.register(simulationAnalyticsRoutes, {
    analytics: services.analytics,
  });
  await app.register(testCredentialModule, {
    testCredentialService: createTestCredentialService({
      wakeRunner: options.settings.wakeRunner,
      database: app.db,
      tokenKey: options.settings.testCredentialKey,
      events: brandDiscovery,
      ...(authTenant.now ? { now: authTenant.now } : {}),
    }),
  });
  const providerCredentialService = createProviderCredentialService({
    database: app.db,
    tokenKey: options.settings.testCredentialKey,
    ...(authTenant.now ? { now: authTenant.now } : {}),
  });
  await app.register(providerCredentialModule, {
    providerCredentialService,
    runTokenSecret: options.settings.runTokenSecret,
  });
  if (options.persona) {
    await app.register(simulationPersonaModule, {
      ...options.persona,
      runTokenSecret: options.settings.runTokenSecret,
    });
  }
  return {
    ...services,
    providerCredentials: providerCredentialService,
  };
}

/** The simulation settings, and what the application built once for them. */
export interface SimulationsRouteOptions {
  readonly settings: SimulationModuleOptions;
  readonly runtime: SimulationRuntime;
  /**
   * The run's default persona. Always present from `loadConfig`; absent lets
   * a test build the runs' routes without it.
   */
  readonly persona?: Omit<SimulationPersonaModuleOptions, 'runTokenSecret'>;
}

async function registerReadiness(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  options: ReadinessModuleOptions | undefined,
): Promise<void> {
  if (!options) return;
  const clock = authTenant.now ? { now: authTenant.now } : {};
  const services = await createReadinessServices({
    database: app.db,
    readiness: options.readiness,
    ...(options.blobStoreFactory
      ? { blobStoreFactory: options.blobStoreFactory }
      : {}),
    ...(options.wakeReadiness ? { wakeReadiness: options.wakeReadiness } : {}),
    ...clock,
  });
  await app.register(readinessModule, { ...options, ...clock, services });
}

/**
 * The services the catalog's tools act through: the routes' own kinds of
 * service, over the same database and stores, so they need the simulation
 * services too, and readiness's where readiness runs. Built for the MCP
 * server, while `buildApp` builds Ask Agentrail's set; none without the
 * simulation services.
 */
function agentToolServicesOf(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  simulations: SimulationServices | undefined,
  wakeRunner: (() => Promise<void>) | undefined,
  readiness: ReadinessServices | undefined,
  feedback: FeedbackConfig | undefined,
  research: ResearchRequestedPublisher | undefined,
  workflows: AgentToolServices['workflows'],
  workspaceIntegrations: WorkspaceIntegrations,
  snapshots: SnapshotReader | undefined,
  scenarioService: ScenarioManagementService,
  payloadStore: PayloadStore,
  prChecks: PrCheckReadService,
  organizations: AgentToolServices['organizations'],
  rawReader: RawStoreReader | undefined,
  rawPipeline: RawPipelineSettings,
  journeysDiagnosticColumn: boolean,
): Omit<AgentToolServices, 'sdkSetup'> | undefined {
  if (!simulations) return undefined;
  const clock = authTenant.now ? { now: authTenant.now } : {};
  const reportFailure = (error: Error) => {
    app.reportFailure(error);
  };
  const brandVaults = createBrandVaultService({
    wakeRunner: wakeRunner,
    database: app.db,
    snapshots,
    research,
    reportFailure,
    ...clock,
  });
  return {
    organizations,
    workspaces: createWorkspaceService({
      database: app.db,
      rawPipeline,
      ...workspaceIntegrations,
      ...clock,
    }),
    context: createOrganizationSwitchService({ database: app.db }),
    brandVaults,
    getStarted: createGetStartedService({
      database: app.db,
      snapshots,
    }),
    recommendations: createRecommendationReadService({ database: app.db }),
    prChecks,
    plugins: createPluginRegistryService({ database: app.db }),
    performance: createPerformanceReadService({
      database: app.db,
      rawReader,
      ...clock,
    }),
    connectorUsage: createConnectorUsageService({
      database: app.db,
      rawReader,
      ...clock,
    }),
    inspections: createConnectorInspectionService({
      database: app.db,
      wakeRunner: wakeRunner,
    }),
    agentToolAnalytics: createAgentToolAnalyticsService({
      database: app.db,
      payloads: payloadStore,
      ...clock,
    }),
    journeys: createJourneysService({
      database: app.db,
      diagnosticColumn: journeysDiagnosticColumn,
      rawReader,
    }),
    journeyAlerts: createJourneyAlertsService({
      database: app.db,
      rawReader,
      ...clock,
    }),
    workflows,
    topics: createTopicService({ database: app.db, ...clock }),
    scenarios: scenarioService,
    tags: createTagService({ database: app.db }),
    simulations,
    starters: createStarterService({ database: app.db }),
    ...(readiness ? { readiness } : {}),
    ...(feedback
      ? {
          feedback: createFeedbackProjectService({
            database: app.db,
            publicUrl: feedback.publicUrl,
            ...clock,
          }),
        }
      : {}),
    ...(feedback?.agentrailSlug
      ? {
          agentrailReports: createAgentrailReportService({
            slug: feedback.agentrailSlug,
            submission: createFeedbackSubmissionService({
              database: app.db,
              publicUrl: feedback.publicUrl,
              ...clock,
            }),
            reportFailure,
            ...clock,
          }),
        }
      : {}),
  };
}

/** What `buildAgentToolServices` reads: the routes' own settings. */
export interface AgentToolServiceSettings {
  readonly simulations: SimulationsRouteOptions | undefined;
  readonly readiness: ReadinessModuleOptions | undefined;
  readonly feedback: FeedbackConfig | undefined;
  readonly brandVaultResearch: ResearchRequestedPublisher | undefined;
  readonly brandDiscovery: RoutesOptions['brandDiscovery'];
  readonly workflowRequests: WorkflowRequestPublisher;
  readonly workflowGoalModelFor: RoutesOptions['workflowGoalModelFor'];
  readonly payloadStore: PayloadStore;
  readonly prChecks: RoutesOptions['prChecks'];
  readonly inviteCodeRequired: boolean;
  readonly integrations: RoutesOptions['integrations'];
  readonly rawReader?: RawStoreReader | undefined;
  /** Where a workspace an agent creates keeps its raw events and journeys. */
  readonly rawPipeline: RawPipelineSettings;
  /** The Local Runner's plan read and report, for the `sdk` tools. */
  readonly sdkSetup: SdkSetupLocalRuns;
  readonly journeysDiagnosticColumn?: boolean | undefined;
}

/**
 * The services the catalog's tools act through, for the MCP server and for
 * Ask Agentrail's answer job. Built with the application rather than with
 * the routes, so a role that answers Ask Agentrail without serving routes
 * (`worker`) has them. They are the routes' own kinds of service, over the
 * same database, stores and publishers; none without the simulation
 * services.
 */
export async function buildAgentToolServices(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  settings: AgentToolServiceSettings,
): Promise<AgentToolServices | undefined> {
  const { simulations, readiness } = settings;
  if (!simulations) return undefined;
  const clock = authTenant.now ? { now: authTenant.now } : {};
  const snapshots = simulations.runtime.snapshots;
  const services = agentToolServicesOf(
    app,
    authTenant,
    createSimulationServices(
      app,
      { ...simulations.settings, ...clock },
      simulations.runtime,
    ),
    simulations.settings.wakeRunner,
    readiness
      ? await createReadinessServices({
          database: app.db,
          readiness: readiness.readiness,
          ...(readiness.blobStoreFactory
            ? { blobStoreFactory: readiness.blobStoreFactory }
            : {}),
          ...(readiness.wakeReadiness
            ? { wakeReadiness: readiness.wakeReadiness }
            : {}),
          ...clock,
        })
      : undefined,
    settings.feedback,
    settings.brandVaultResearch,
    workflowManagementFor(
      app,
      authTenant,
      simulations,
      settings.workflowRequests,
      settings.brandDiscovery.attempts,
      settings.workflowGoalModelFor,
    ),
    workspaceIntegrationsOf(app, settings.integrations),
    snapshots,
    scenarioManagementFor(
      app,
      authTenant,
      simulations,
      settings.brandDiscovery.attempts,
    ),
    settings.payloadStore,
    prCheckReadServiceOf(app, simulations, settings.prChecks),
    organizationServiceOf(
      app,
      authTenant,
      settings.brandDiscovery,
      settings.inviteCodeRequired,
      settings.rawPipeline,
    ),
    settings.rawReader,
    settings.rawPipeline,
    settings.journeysDiagnosticColumn === true,
  );
  return services && { ...services, sdkSetup: settings.sdkSetup };
}

/**
 * Fills the slot Ask Agentrail's answer job reads the catalog's handlers
 * from, over the tool services. Called once, as the application is built,
 * by every role that runs the job or serves its routes.
 */
export function registerAskAgentrailHandlers(
  slot: ToolHandlerSlot,
  registry: AgentToolRegistry,
  services: AgentToolServices,
): void {
  slot.fill(registry.tools, registry.handlers, createCardFacts(services));
}

/** The MCP server, when it is configured. */
async function registerAgentTools(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  services: AgentToolServices | undefined,
  registryOf: ((services: AgentToolServices) => AgentToolRegistry) | undefined,
  agentAccess: AgentAccessService,
): Promise<void> {
  if (!authTenant.mcp || !services || !registryOf) return;
  await app.register(agentToolsModule, {
    ...authTenant.mcp,
    agentAccess,
    services,
    registry: registryOf(services),
  });
}

function reportSignInFailure(app: FastifyInstance, raw: unknown): void {
  // The library's handler is its own, so no route error handler translates
  // a database error on its way: done here, before it is logged.
  const error = translateDatabaseError(raw);
  app.reportFailure(
    error instanceof Error
      ? error
      : new InvariantViolationError(
          'The sign-in server failed with a value that is not an error',
          {
            cause: error,
          },
        ),
  );
}

/**
 * Agentrail's own sign-in server, where its keys are configured: the server,
 * and the module that mounts it. `agentAccess` is read only once a grant ends,
 * after the routes are registered.
 */
function signInServerOf(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  agentAccess: () => AgentAccessService,
  accountObserver: AccountObserver | undefined,
):
  | {
      readonly server: ConnectedAppAuthServer;
      readonly module: Parameters<typeof connectedAppAuthModule>[1];
    }
  | undefined {
  const mcp = authTenant.mcp;
  const own: OwnSignInServerConfig | undefined = mcp?.ownServer;
  if (!mcp || !own) return undefined;
  const now = authTenant.now ?? (() => new Date());
  const server = createConnectedAppAuthServer({
    resource: mcp.resource,
    readOnlyResource: mcp.readOnlyResource,
    cliClientId: own.cliClientId,
    ...(mcp.registeredDeviceClients ? { registeredDeviceClients: true } : {}),
    signingKey: own.signingJwk,
    cookieKeys: own.cookieKeys,
    store: createRecordStore(app.db, now),
    switchPolicy: createOrganizationSwitchPolicy({
      database: app.db,
      agentAccess: {
        isDisconnected: (input) => agentAccess().isDisconnected(input),
      },
    }),
    onGrantRevoked: (event) =>
      agentAccess().endAuthorization({
        externalAuthOrgId: event.account.externalAuthOrgId,
        consentRef: event.grantId,
        reason: event.reason,
      }),
    onServerError: (error) => reportSignInFailure(app, error),
    now,
  });
  const ticketKey = ticketKeyOf(own.cookieKeys[0]);
  return {
    server,
    module: {
      server,
      mcpHost: new URL(mcp.resource).host,
      webAppUrl: mcp.webAppUrl,
      ticketKey,
      now,
      ...(accountObserver ? { accountObserver } : {}),
      service: createConnectService({
        database: app.db,
        server,
        ticketKey,
        now,
      }),
    },
  };
}

/** What Ask Agentrail's routes send its answer job (`app.ts`). */
export interface AskAgentrailRouteOptions {
  readonly requests: AnswerRequests;
  readonly tokens: RealtimeTokens;
  /** The chat's model, which an answer a new question leaves is priced as. */
  readonly pricedAs: PricedModel;
}

/**
 * Ask Agentrail's saved conversations are always available. A configured
 * answer runtime supplies execution; the catalog's handlers its answer job
 * calls are filled when the application is built (`app.ts`), so a role that
 * runs the job without these routes has them too.
 */
async function registerAskAgentrail(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  options: AskAgentrailRouteOptions | undefined,
  tools: readonly AgentTool[],
): Promise<void> {
  await app.register(askAgentrailModule, {
    service: createAskAgentrailService({
      database: app.db,
      tools,
      ...(options
        ? {
            execution: {
              requests: options.requests,
              tokens: options.tokens,
              pricedAs: options.pricedAs,
            },
          }
        : {}),
      ...(authTenant.now ? { now: authTenant.now } : {}),
    }),
  });
}

function organizationServiceOf(
  app: FastifyInstance,
  authTenant: AuthTenantDependencies,
  brandDiscovery: RoutesOptions['brandDiscovery'],
  inviteCodeRequired: boolean,
  rawPipeline: RawPipelineSettings,
) {
  return createOrganizationService({
    gettingIn: brandDiscovery.gettingIn,
    database: app.db,
    externalAuth: authTenant.externalAuth,
    inviteCodeRequired,
    rawPipeline,
    reportFailure: (error) => {
      app.reportFailure(error);
    },
    ...(authTenant.now ? { now: authTenant.now } : {}),
  });
}

/** The vendors' notices take the WorkOS receiver's body limit. */
const WEBHOOK_BODY_LIMIT_BYTES = 262_144;

/**
 * What the application built for its extensions' routes, beside what the
 * routes build themselves (`ApiServices`).
 */
export type ExtensionRouteBase = Pick<
  ApiServices,
  | 'config'
  | 'inngest'
  | 'telemetry'
  | 'addressResolver'
  | 'queueBacklog'
  | 'brandAttempts'
>;

export interface RoutesOptions {
  rawIngestTasks: number;
  writeSessionSource?: boolean;
  clickhouse?: FastifyPluginAsync;
  /**
   * The GitHub App's pull request reader, where it is configured: the
   * drafted check file reads the repository through it.
   */
  prChecks?: { readonly github: GithubPullRequests };
  authTenant?: AuthTenantDependencies;
  /**
   * Present whenever the simulation settings are, which `loadConfig` always
   * produces. Absent lets a test build an application without the feature.
   */
  simulations?: SimulationsRouteOptions;
  /** Asks for Brand Vault research after the page's changes commit. */
  brandVaultResearch: ResearchRequestedPublisher | undefined;
  /** Emits Inngest cancel events when support stops all runs for an org. */
  cancelBrandVaultRuns?: BrandVaultRunCanceller;
  /**
   * Brand discovery's asks, sent after a stored credential commits: getting
   * in again with a stored login, and discovery for what is now due.
   */
  brandDiscovery: {
    readonly gettingIn: GettingInRequestedPublisher;
    readonly attempts: AttemptsRequestedPublisher;
  };
  workflowRequests: WorkflowRequestPublisher;
  /**
   * The goal writer's model, where generation is set (a workflow added in a
   * sentence), recording its spend against `spend`.
   */
  workflowGoalModelFor?: (spend: SpendAttribution) => SetupGenerationModel;
  /** Present when readiness runs (`ApiConfig.readiness`). */
  readiness?: ReadinessModuleOptions;
  onboarding?: OnboardingService;
  /** Present when feedback projects are served (`ApiConfig.feedback`). */
  feedback?: FeedbackConfig;
  /** Whether creating an organization asks for an invite code. */
  inviteCodeRequired: boolean;
  /** Whether the journeys pages read `linked_journeys.diagnostic_only`. */
  journeysDiagnosticColumn: boolean;
  /** How a route asks to tell a person something, after its commit. */
  notifications: NotificationService;
  /** How the collector asks for a workspace to be linked, after its commit. */
  journeyLinkRequests: JourneyLinkRequests;
  locateAddress: import('../ports/ip-location.js').IpLocationLookup;
  /** Where captured MCP and WebMCP payloads are kept. */
  payloadStore: PayloadStore;
  /**
   * The raw-event queue, where `RAW_QUEUE_*` is set: where the collector
   * sends a queue-mode workspace's calls after they commit.
   */
  rawEvents?: RawEventLog;
  /** What an extension adds to capture, where an extension adds it. */
  captureObserver?: CaptureObserver;
  /**
   * Agentrail's own sign-ups, API keys, app approvals and invitation
   * acceptances, observed by a checkpoint, where an extension adds one.
   */
  accountObserver?: AccountObserver;
  /** How many runs each organization may still start (`ExecutionQuotaPort`). */
  quota: ExecutionQuotaPort;
  /** The products built on Core, whose routes follow Core's own. */
  extensions: readonly ApiExtension[];
  /** What the application built for those extensions' routes. */
  extensionBase: ExtensionRouteBase;
  rawReader?: RawStoreReader | undefined;
  /**
   * Whether the queue modes can be set here (the queue and ClickHouse are
   * configured), and so where a new workspace starts (`newWorkspaceStorage`).
   */
  rawPipeline?: RawPipelineSettings;
  rawPipelineAdminRoutes?: RawPipelineExtension['adminRoutes'];
  /** Present where readiness runs and the journeys' settings are set. */
  agentJourneys?: AgentJourneyServices;
  /** Present where brand discovery's settings are set. */
  brandAttempts?: AttemptService;
  /** Getting in's customer and sandbox routes, beside the attempts'. */
  gettingIn?: GettingInService;
  /** Present where the collector image for capture sandboxes is set. */
  brandCaptures?: CaptureSandboxService;
  /** Where Ask Agentrail's model has its provider's key (`ApiConfig.askAgentrail`). */
  askAgentrail?: AskAgentrailRouteOptions;
  /**
   * What the MCP server's tools act through (`buildAgentToolServices`),
   * built once with the application so Ask Agentrail's answer job acts
   * through the same ones; absent without the simulation services.
   */
  agentToolServices?: AgentToolServices;
  /**
   * The catalog over a set of those services (`composeAgentToolRegistry`):
   * Core's tools and its extensions'. Present with `agentToolServices`.
   */
  agentToolRegistryOf?: (services: AgentToolServices) => AgentToolRegistry;
  /**
   * SDK setup's page: served
   * wherever people are, setup on or not, since its availability read is
   * how the web finds out; and the setup pool's routes, where runners are
   * configured. Absent lets a test build an application without it.
   */
  sdkSetup?: SdkSetupModuleOptions;
  /** Present where a vendor is configured (`ApiConfig.integrations`). */
  integrations?: {
    service: IntegrationService;
    webhookService: IntegrationWebhookService;
    publisher: IntegrationEventPublisher;
  };
}

type WorkspaceIntegrations = Pick<
  Parameters<typeof createWorkspaceService>[0],
  'integrations'
>;

/**
 * Where integrations are configured, a workspace's deletion ends its
 * connections, whether an Admin or an agent deletes it.
 */
function workspaceIntegrationsOf(
  app: FastifyInstance,
  integrations: RoutesOptions['integrations'],
): WorkspaceIntegrations {
  if (!integrations) return {};
  return {
    integrations: {
      publisher: integrations.publisher,
      reportFailure: (error: Error) => {
        app.reportFailure(error);
      },
    },
  };
}

export const routes: FastifyPluginAsync<RoutesOptions> = async (
  app,
  {
    clickhouse,
    authTenant,
    simulations,
    brandVaultResearch,
    cancelBrandVaultRuns,
    brandDiscovery,
    workflowRequests,
    workflowGoalModelFor,
    readiness,
    onboarding,
    feedback,
    inviteCodeRequired,
    journeysDiagnosticColumn,
    notifications,
    journeyLinkRequests,
    rawIngestTasks,
    writeSessionSource,
    locateAddress,
    payloadStore,
    rawEvents,
    captureObserver,
    accountObserver,
    rawPipeline,
    rawPipelineAdminRoutes,
    rawReader,
    agentJourneys,
    brandAttempts,
    gettingIn,
    brandCaptures,
    askAgentrail,
    agentToolServices,
    agentToolRegistryOf,
    integrations,
    prChecks,
    sdkSetup,
    quota,
    extensions,
    extensionBase,
  },
) => {
  await app.register(errorContractPlugin);
  const prCheckReads = prCheckReadServiceOf(app, simulations, prChecks);
  await app.register(healthRoutes);
  const workspaceIntegrations = workspaceIntegrationsOf(app, integrations);
  const pipeline = rawPipeline ?? {
    appEnv: 'test',
    queueConfigured: false,
    clickhouseConfigured: false,
    queueOnlyEnabled: false,
  };
  if (authTenant) {
    if (authTenant.agentAuth) {
      await app.register(agentAuthModule, {
        service: createAgentAuthService(authTenant.agentAuth),
      });
    }
    if (authTenant.localAuth) {
      await app.register(localAuthModule, { service: authTenant.localAuth });
    }
    const identityMirror = authTenant.identityMirror;
    if (authTenant.authEventPublisher && identityMirror) {
      await app.register(authEventModule, {
        authEventService:
          authTenant.authEventService ??
          createAuthEventService({
            database: app.db,
            externalAuth: identityMirror,
            publisher: authTenant.authEventPublisher,
            ...(authTenant.authEmails
              ? { authEmails: authTenant.authEmails.publisher }
              : {}),
            ...(authTenant.now ? { now: authTenant.now } : {}),
            ...(authTenant.webhookHandoffTimeoutMs
              ? { handoffTimeoutMs: authTenant.webhookHandoffTimeoutMs }
              : {}),
          }),
        bodyLimitBytes: authTenant.webhookBodyLimitBytes ?? 262_144,
      });
    }
    // Signed by the vendors, not by a person: outside authentication, as
    // WorkOS's receiver is.
    if (integrations) {
      await app.register(integrationWebhookModule, {
        webhookService: integrations.webhookService,
        bodyLimitBytes: WEBHOOK_BODY_LIMIT_BYTES,
      });
    }
    // Agentrail's own sign-in server for MCP hosts and the CLI, where it is
    // configured.
    const signIn = signInServerOf(
      app,
      authTenant,
      () => agentAccess,
      accountObserver,
    );
    // One service for the switch, the list and what the MCP server records.
    const agentAccess = createAgentAccessService({
      database: app.db,
      externalAuth: authTenant.externalAuth,
      ...(signIn
        ? {
            connectedAppAuth: {
              server: signIn.server,
              reportError: (error: unknown) => reportSignInFailure(app, error),
            },
          }
        : {}),
      ...(authTenant.now ? { now: authTenant.now } : {}),
    });
    // Customer API keys: the Admin's key page, and how `requireApiKey`
    // finds a presented key.
    const apiKeyService = createApiKeyService({
      database: app.db,
      ...(authTenant.now ? { now: authTenant.now } : {}),
    });
    await app.register(authenticationPlugin, {
      verifier: authTenant.accessTokenVerifier,
      apiKeys: apiKeyService,
      reportFailure: (error) => {
        app.reportFailure(error);
      },
      ...(signIn && authTenant.mcp
        ? {
            connectedAppTokens: {
              server: signIn.server,
              resource: authTenant.mcp.resource,
              readOnlyResource: authTenant.mcp.readOnlyResource,
            },
          }
        : {}),
      ...(authTenant.agentCredentialValidator
        ? {
            agentCredentialValidator: authTenant.agentCredentialValidator,
            agentCredentialSecurityFacts: createAgentCredentialSecurityFacts({
              database: app.db,
            }),
          }
        : {}),
      accessContext: accessContextService,
    });
    await app.register(authSyncOperationModule, {
      authSyncOperationService: createAuthSyncOperationPollingService({
        database: app.db,
      }),
    });
    await app.register(identityModule, {
      ...(accountObserver ? { accountObserver } : {}),
      identityService: createIdentityService({
        database: app.db,
        externalAuth: authTenant.externalAuth,
        inviteCodeRequired,
        ...(authTenant.now ? { now: authTenant.now } : {}),
        ...(authTenant.signups
          ? {
              signups: {
                publisher: authTenant.signups.publisher,
                reportFailure: (error: Error) => {
                  app.reportFailure(error);
                },
              },
            }
          : {}),
      }),
    });
    const organizationService = organizationServiceOf(
      app,
      authTenant,
      brandDiscovery,
      inviteCodeRequired,
      pipeline,
    );
    await app.register(executionQuotaRoutes, {
      quota,
      ...(authTenant.now ? { now: authTenant.now } : {}),
    });
    await app.register(organizationModule, { organizationService });
    await app.register(pluginPerformanceModule, {
      registry: createPluginRegistryService({ database: app.db }),
      performance: createPerformanceReadService({
        database: app.db,
        rawReader,
        ...(authTenant.now ? { now: authTenant.now } : {}),
      }),
    });
    await app.register(connectorUsageModule, {
      usage: createConnectorUsageService({
        database: app.db,
        rawReader,
        ...(authTenant.now ? { now: authTenant.now } : {}),
      }),
    });
    await app.register(apiKeyModule, {
      apiKeyService,
      ...(accountObserver ? { accountObserver } : {}),
    });
    const workflowService = workflowManagementFor(
      app,
      authTenant,
      simulations,
      workflowRequests,
      brandDiscovery.attempts,
      workflowGoalModelFor,
    );
    await app.register(workflowModule, { workflowService });
    await app.register(
      productTourModule,
      authTenant.now ? { now: authTenant.now } : {},
    );
    await app.register(organizationSwitchModule, {
      organizationSwitchService: createOrganizationSwitchService({
        database: app.db,
      }),
    });
    await app.register(workspaceModule, {
      workspaceService: createWorkspaceService({
        database: app.db,
        rawPipeline: pipeline,
        ...workspaceIntegrations,
        onDeleted: (scope) => {
          for (const extension of extensions) {
            extension.onWorkspaceDeleted?.(scope);
          }
        },
        ...(authTenant.now ? { now: authTenant.now } : {}),
      }),
    });
    const scenarioService = scenarioManagementFor(
      app,
      authTenant,
      simulations,
      brandDiscovery.attempts,
    );
    await app.register(scenarioModule, { scenarioService });
    await app.register(settingsOverviewModule);
    await app.register(
      recommendationModule,
      recommendationServicesOf(app, authTenant, simulations),
    );
    // PR checks' page.
    await app.register(prCheckRoutes, { service: prCheckReads });
    await registerDefinitions(
      app,
      authTenant,
      brandVaultResearch,
      simulations?.runtime.snapshots,
      simulations?.settings.wakeRunner,
    );
    await registerFeedback(app, authTenant, feedback);
    if (integrations) {
      await app.register(integrationModule, {
        integrationService: integrations.service,
      });
    }
    if (sdkSetup) await app.register(sdkSetupModule, sdkSetup);
    if (clickhouse) await app.register(clickhouse);
    const customerJourneys = createJourneysService({
      database: app.db,
      diagnosticColumn: journeysDiagnosticColumn,
      rawReader,
    });
    const journeyIngest = await registerJourneyIngest(
      app,
      authTenant,
      journeyLinkRequests,
      locateAddress,
      payloadStore,
      rawEvents,
      rawIngestTasks,
      customerJourneys,
      rawReader,
      captureObserver,
      writeSessionSource === true,
    );
    // Reported to by a journey's sandbox, with its own token.
    if (agentJourneys)
      await app.register(journeyInternalRoutes, {
        records: agentJourneys.records,
        reportSecret: agentJourneys.reportSecret,
      });
    // Reported to by a brand discovery attempt's sandbox, with its own token.
    if (brandAttempts)
      await app.register(attemptInternalRoutes, {
        attempts: brandAttempts,
        reportFailure: (error) => {
          app.reportFailure(error);
        },
      });
    // Getting in's tools (mail, credentials, the recorder's state save),
    // under the same attempt token, and the customer's access read.
    if (brandAttempts && gettingIn)
      await app.register(gettingInInternalRoutes, {
        gettingIn,
        tokenSecret: brandAttempts.tokenSecret,
      });
    if (gettingIn) await app.register(accessRoutes, { gettingIn });
    // Reported to by a capture request's sandbox, with its own token.
    if (brandCaptures)
      await app.register(captureInternalRoutes, {
        captures: brandCaptures,
        reportFailure: (error) => {
          app.reportFailure(error);
        },
      });
    // Registered whether or not a provider is configured: the read still
    // answers, and the advance still tells a client that automatic setup is
    // unavailable instead of the route disappearing.
    if (onboarding) {
      await app.register(onboardingModule, {
        onboardingService: onboarding,
        ...(gettingIn ? { gettingIn } : {}),
      });
    }
    const simulationServices = await registerSimulations(
      app,
      authTenant,
      simulations,
      brandDiscovery,
    );
    // The Customer API, over the same services the web app's routes use;
    // it launches and reads runs, so it is served where simulations are.
    if (simulationServices) {
      await app.register(customerApiModule, {
        customerApi: createCustomerApiService({
          database: app.db,
          snapshots: simulations?.runtime.snapshots,
          workflows: workflowService,
          scenarios: scenarioService,
          topics: createTopicService({
            database: app.db,
            ...(authTenant.now ? { now: authTenant.now } : {}),
          }),
          runNow: simulationServices.runNow,
          runs: simulationServices.read,
          quota,
          ...(authTenant.now ? { now: authTenant.now } : {}),
        }),
      });
    }
    await registerReadiness(app, authTenant, readiness);
    await app.register(agentAccessModule, {
      service: agentAccess,
      setup: agentSetupOf(authTenant.mcp),
    });
    if (signIn) await app.register(connectedAppAuthModule, signIn.module);
    await registerAgentTools(
      app,
      authTenant,
      agentToolServices && gettingIn
        ? { ...agentToolServices, gettingIn }
        : agentToolServices,
      agentToolRegistryOf,
      agentAccess,
    );
    await registerAskAgentrail(
      app,
      authTenant,
      askAgentrail,
      agentToolServices && agentToolRegistryOf
        ? agentToolRegistryOf(agentToolServices).tools
        : agentTools,
    );
    await app.register(invitationModule, {
      ...(accountObserver ? { accountObserver } : {}),
      invitationService: createInvitationService({
        database: app.db,
        externalAuth: authTenant.externalAuth,
        ...(authTenant.invitationNotifier
          ? { notifier: authTenant.invitationNotifier }
          : {}),
        ...(authTenant.now ? { now: authTenant.now } : {}),
      }),
    });
    await app.register(membershipModule, {
      membershipService: createMembershipService({
        database: app.db,
        externalAuth: authTenant.externalAuth,
        reportFailure: (error) => {
          app.reportFailure(error);
        },
        ...(authTenant.now ? { now: authTenant.now } : {}),
      }),
    });
    // The products built on Core: their routes follow Core's own, over the
    // services Core built for its own.
    for (const extension of extensions) {
      // eslint-disable-next-line no-await-in-loop -- each extension's routes follow the one before, in the order given
      await extension.registerRoutes?.('ordinary', app, {
        ...extensionBase,
        authTenant,
        now: authTenant.now,
        rawReader,
        rawPipeline: pipeline,
        rawPipelineAdminRoutes,
        simulations,
        readiness,
        agentJourneys,
        agentAccess,
        notifications,
        customerJourneys,
        journeyIngest,
        cancelBrandVaultRuns,
      });
    }
  }
};
