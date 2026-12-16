import { withDatabaseHooks } from './ports/database-hooks.js';
import { createDockerSandboxes } from './adapters/docker-sandbox/sandboxes.js';
import { createLocalReadinessWorker } from './adapters/local-readiness/worker.js';
import { createReadinessExecutionService } from './modules/agent-readiness/execution-service.js';
import { createRecordingSummaryFunctions } from './inngest/functions/recording-summary.js';
import { RECORDING_SUMMARY_REQUESTED } from './modules/simulations/recording-summary-events.js';
import { createSimulationRunReadService } from './modules/simulations/run-read-service.js';
import { createRunnerWorkPublisher } from './inngest/publishers/runner-work-publisher.js';
import type { RecordStorage } from './modules/simulation-judging/record-loading.js';
import { noQueueBacklogProbe } from './adapters/no-queue-backlog-probe.js';
import type {
  RawQueueComposition,
  RawQueueRuntime,
  SqsSettings,
  ObserverQueueRuntime,
} from './ports/raw-queue.js';
import type {
  ApiExtension,
  CaptureObserverComposition,
  CaptureObserverContext,
} from './extensions/api-extension.js';
import { composeAgentToolRegistry } from './modules/agent-tools/registry.js';
import type { AgentToolServices } from './modules/agent-tools/tool-kit.js';
import {
  checkExtensions,
  repositoryClaimsOf,
  singleSlot,
} from './extensions/compose.js';
import { unlimitedExecutionQuota } from './modules/simulations/execution-quota.js';
import type { ClickHouseRoutesFactory } from './ports/clickhouse-routes.js';
import type { JourneyLinkingService } from './ports/journey-linking.js';
import type { LinkingEngine } from './ports/linking-engine.js';
import { createJourneyLinkingEngine } from './adapters/journey-linking/journey-linker-engine.js';
import type { SettledJourneyReader } from './ports/settled-journey-reader.js';
import {
  ARGUS_ROLE_DEFAULT,
  BRAND_VAULT_ALTERNATIVES_PROCESSOR,
  RAW_LINK_CAPACITY_DEFAULT,
  RAW_INGEST_TASKS_DEFAULT,
} from './plugins/config.js';
import cors from '@fastify/cors';
import type { BlobStore, DeletableBlobStore } from '@agentrail/blob-storage';
import type { DatabaseRuntime, IntegrationProvider } from '@agentrail/db';
import Fastify, {
  LogController,
  type FastifyInstance,
  type RawReplyDefaultExpression,
  type RawRequestDefaultExpression,
  type RawServerDefault,
} from 'fastify';
import type { Inngest, InngestFunction } from 'inngest';
import type { Logger } from 'pino';

import {
  createSmtpInvitationNotifier,
  createSmtpMailer,
  createSmtpSend,
} from './adapters/smtp/smtp-mailer.js';
import {
  createLocalAuthService,
  createLocalIdentityDirectory,
  createSessionTokenVerifier,
  deriveLocalAuthKeys,
} from './modules/local-auth/index.js';
import type { LocalAuthMailer } from './ports/local-auth-mailer.js';
import { databasePlugin } from './plugins/database.js';
import { journeyLinkingObserverPlugin } from './plugins/journey-linking-observer.js';
import { createJourneyLinkingHealth } from './modules/journey-linking/health-service.js';
import type {
  ApiConfig,
  AskAgentrailConfig,
  LocalAuthConfig,
  OwnSignInServerConfig,
  BrandResearchConfig,
  ModelProvidersConfig,
  SetupGenerationConfig,
} from './plugins/config.js';
import { createModelRouter } from './adapters/models/router.js';
import { createModelCallRecorder } from './modules/model-spend/index.js';
import {
  recordedBrandVaultModels,
  recordedSetupGenerationModel,
  recordedSetupGenerationModels,
} from './adapters/models/recording-model.js';
import type { SpendAttribution } from './ports/model-spend.js';
import { createReadinessWorkPublisher } from './inngest/publishers/readiness-work-publisher.js';
import { createInngestClient } from './inngest/client.js';
import { createFailedJobReporter } from './inngest/failed-job-reporter.js';
import { createJobCorrelation } from './inngest/job-correlation.js';
import {
  createAskAgentrailFunctions,
  createAuthTenantFunctions,
  createAgentJourneyFunctions,
  brandAttemptFunctionSet,
  type BrandDiscoveryWiring,
  createBrandCaptureFunctions,
  createAgentReadinessFunctions,
  createAgentToolAnalyticsFunctions,
  createJourneyLinkingFunctions,
  createRawRetentionFunctions,
  createJourneyAlertsFunctions,
  createPluginPerformanceFunctions,
  createConnectorUsageFunctions,
  createSignInFunctions,
  createIntegrationFunctions,
  createBrandVaultFunctions,
  createWorkflowFunctions,
  createNotificationFunctions,
  createOnboardingFunctions,
  createSimulationFunctions,
  createSimulationJudgingFunctions,
  createWorkflowGateFunctions,
  createRecommendationsFunctions,
  createPrCheckFunctions,
  createSdkSetupFunctions,
} from './inngest/functions/index.js';
import {
  createSdkSetupAttemptPublisher,
  createSdkSetupDiscoveryPublisher,
} from './inngest/publishers/sdk-setup-publisher.js';
import {
  createSdkSetupGatewayCalls,
  createSdkSetupLocalRuns,
  createSdkSetupPullRequestTracking,
  createSdkSetupRunner,
  createSdkSetupService,
  INSTRUCTION_PACK_VERSION,
  SDK_SETUP_CAPS,
  type SdkSetupAttemptEvents,
  type SdkSetupGithubAccess,
} from './modules/sdk-setup/index.js';
import { createGithubSdkSetup } from './adapters/integration-vendors/github-sdk-setup.js';
import {
  createBrandVaultRunCanceller,
  createProbeReportedPublisher,
  createResearchRequestedPublisher,
} from './inngest/publishers/brand-vault-publisher.js';
import { createJudgingRequestPublisher } from './inngest/publishers/simulation-judging-publisher.js';
import {
  createCaptureSandboxService,
  createSnapshotReader,
  type CapturePath,
  type CaptureSandboxService,
} from './modules/brand-vaults/index.js';
import { verifyJourneyShadowSources } from './modules/journey-ingest/index.js';
import {
  openSimulationRecordStore,
  type SimulationRuntime,
} from './modules/simulations/index.js';
import {
  createCaptureReportedPublisher,
  createPublicScanEndedPublisher,
  createReadinessScoringPublisher,
} from './inngest/publishers/agent-readiness-publisher.js';
import { createAgentJourneyPublisher } from './inngest/publishers/agent-journey-publisher.js';
import { createJourneyLinkRequestPublisher } from './inngest/publishers/journey-linking-publisher.js';
import {
  createAgentJourneyServices,
  loadRecorderProgram,
  type AgentJourneyServices,
} from './modules/agent-journeys/index.js';
import type { CaptureSandboxes } from './ports/capture-sandbox.js';
import type { DiscoverySandboxes } from './ports/discovery-sandbox.js';
import {
  attemptKinds,
  createGettingInService,
  type AttemptKinds,
  type GettingInService,
  createAttemptService,
  type AttemptService,
} from './modules/brand-vaults/attempts/index.js';
import {
  createAttemptsRequestedPublisher,
  createGettingInRequestedPublisher,
} from './inngest/publishers/brand-discovery-publisher.js';
import { createAttemptReportedPublisher } from './inngest/publishers/attempt-reported-publisher.js';
import { evidenceStoreConfiguration } from './modules/agent-readiness/evidence-store.js';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStoreFactory } from './ports/blob-store-factory.js';
import { createBlobPayloadStore } from './adapters/payload-store.js';
import { payloadStoreConfiguration } from './modules/agent-tool-analytics/index.js';
import {
  requireRawClickHouseClientFactory,
  type RawClickHouseClientFactory,
  rawClickHouseReader,
  type RawClickHouseClient,
} from './ports/raw-clickhouse.js';
import {
  createClickHouseSettledJourneysReader,
  createClickHouseSettledJourneysWriter,
  type RawStoreReader,
} from './adapters/raw-store/index.js';
import type {
  RawPipelineExtension,
  RawPipelineSettings,
} from './ports/raw-pipeline.js';
import { createDnsAddressResolver } from './adapters/dns/address-resolver.js';
import { createPrCheckWeb } from './adapters/pr-check-web/pr-check-web-adapter.js';
import type { PrCheckWeb } from './ports/pr-check-web.js';
import type {
  GithubPullRequests,
  GithubSourceReader,
  IntegrationVendor,
} from './ports/integration-vendor.js';
import type { AddressResolver } from './ports/address-resolver.js';
import type { WorkerBatchFactory, WorkerPool } from './ports/worker-batch.js';
import {
  JOURNEY_SANDBOX_TIME_LIMIT_MS,
  type JourneySandboxes,
} from './ports/journey-sandbox.js';
import { createParallelAlternatives } from './adapters/parallel/parallel-adapter.js';
import {
  createExaPageCopy,
  createExaWordingSearch,
} from './adapters/exa/exa-adapter.js';
import { createInngestRuns } from './adapters/inngest/run-status.js';
import type { InngestRuns } from './ports/inngest-runs.js';
import { createWikidataAdapter } from './adapters/wikidata/wikidata-adapter.js';
import { createContextDevScrapeAdapter } from './adapters/context-dev/context-dev-scrape.js';
import {
  createGithubPullRequests,
  createGithubSourceReader,
} from './adapters/integration-vendors/github.js';
import { createSlackMessenger } from './adapters/integration-vendors/slack.js';
import {
  createJourneyAlertsPassService,
  type SlackAlerts,
} from './modules/journey-alerts/index.js';
import { createBrandVaultModel } from './adapters/anthropic/brand-vault-model.js';
import { createSetupGenerationModel } from './adapters/anthropic/setup-generation-model.js';
import { createOpenAiBrandVaultModel } from './adapters/openai/brand-vault-model.js';
import { createOpenAiSetupGenerationModel } from './adapters/openai/setup-generation-model.js';
import type {
  BrandVaultModel,
  BrandVaultModels,
  BrandVaultRole,
} from './ports/brand-vault-model.js';
import {
  ModelProviderError,
  type QuestionModel,
} from './ports/model-client.js';
import type { SetupGenerationModel } from './ports/setup-generation.js';
import { EXTRACTION_MODEL } from './prompts/brand-vaults/cli-command.js';
import { PROFILE_MODEL } from './prompts/brand-vaults/profile.js';
import { RESOLVE_MODEL } from './prompts/brand-vaults/resolve.js';
import { STEPS_MODEL } from './prompts/brand-vaults/steps.js';
import { WORKFLOW_MODEL } from './prompts/setup-generation/workflows.js';
import { jobWordsOf } from './modules/workflows/job-words.js';
import type { BlockedPageReader } from './ports/blocked-pages.js';
import type { WikidataEntityLookup } from './ports/wikidata-entities.js';
import type {
  AlternativesProcessor,
  ResearchProviders,
} from './ports/brand-research.js';
import { createWorkersAiPersonaChat } from './adapters/cloudflare/workers-ai-adapter.js';
import { createAgentMailClient } from './adapters/agentmail/agentmail-client.js';
import { createAnthropicPersonaChooser } from './adapters/models/anthropic-messages.js';
import type { SimulationInbox } from './ports/simulation-inbox.js';
import type {
  PersonaChat,
  PersonaChooser,
} from './ports/simulation-persona.js';
import { createWorkflowRequestPublisher } from './inngest/publishers/workflow-publisher.js';
import { createOnboardingStagePublisher } from './inngest/publishers/onboarding-publisher.js';
import { createNotificationPublisher } from './inngest/publishers/notification-publisher.js';
import { createInngestSignupPublisher } from './inngest/publishers/signup-publisher.js';
import { createSlackWebhookSignupNoticeSender } from './adapters/slack-webhook/slack-webhook-adapter.js';
import { createNotificationService } from './modules/notifications/service.js';
import { createIntegrationVendors } from './adapters/integration-vendors/index.js';
import { createIntegrationEventPublisher } from './inngest/publishers/integration-publisher.js';
import {
  createIntegrationService,
  createIntegrationSystemService,
  createIntegrationWebhookService,
} from './modules/integrations/index.js';
import type {
  IntegrationEventPublisher,
  IntegrationSystemService,
} from './modules/integrations/index.js';
import { createCustomerIoEmailSender } from './adapters/customer-io/customer-io-adapter.js';
import { createOnboardingService } from './modules/onboarding/index.js';
import { registerInngest } from './inngest/register.js';
import { installCloudFrontViewerAddress } from './plugins/cloudfront-viewer-address.js';
import { createAskAgentrailModel } from './adapters/anthropic/ask-agentrail-adapter.js';
import { createAskAgentrailResponsesModel } from './adapters/models/ask-agentrail-responses.js';
import { OPENAI_BASE_URL } from './adapters/models/openai-chat.js';
import { createAskAgentrailPublisher } from './inngest/publishers/ask-agentrail-publisher.js';
import {
  createConversationLive,
  createRealtimeTokens,
} from './inngest/realtime/ask-agentrail-channel.js';
import {
  createToolHandlerSlot,
  type ToolHandlerSlot,
} from './modules/ask-agentrail/index.js';
import type { AskAgentrailModel } from './ports/ask-agentrail-model.js';
import { errorHandlerPlugin } from './errors/error-handler.js';
import { ConfigurationError, InvariantViolationError } from './errors/index.js';
import {
  buildAgentToolServices,
  registerAskAgentrailHandlers,
  routes,
  type AuthTenantDependencies,
  type SimulationsRouteOptions,
} from './modules/routes.js';
import type { ReadinessModuleOptions } from './modules/agent-readiness/index.js';
import {
  captureRoutes,
  healthOnlyRoutes,
  livenessOnlyRoutes,
  rolePlanOf,
} from './roles.js';
import {
  createAuthEventService,
  type AuthJourneySteps,
} from './modules/auth-events/index.js';
import { openapiPlugin } from './plugins/openapi.js';
import { observabilityPlugin } from './plugins/observability.js';
import {
  ORDINARY_ROUTE_DEADLINE_MS,
  ordinaryRouteDeadlinePlugin,
} from './plugins/ordinary-route-deadline.js';
import {
  createRequestId,
  requestContextPlugin,
} from './plugins/request-context.js';
import { schemaPlugin } from './plugins/schema.js';
import { rateLimitPlugin } from './plugins/rate-limit.js';
import type {
  BackendJourneyRecorder,
  ShadowJourneyRecorder,
} from './ports/backend-journey-recorder.js';
import {
  createJourneySends,
  journeyRecorderPlugin,
  installJourneyHandlerScope,
} from './plugins/journey-recorder.js';
import { createAgentrailJourneyRecorder } from './adapters/agentrail/journey-recorder.js';
import { createIpLocationLookup } from './adapters/ip-location.js';
import type { IpLocationLookup } from './ports/ip-location.js';
import { requestTextPlugin } from './plugins/request-text.js';
import {
  createNoopTelemetry,
  reportException,
  type Telemetry,
} from './observability/reporter.js';
import { createLogger } from './observability/logger.js';

interface AppOptions {
  cloudRawPipeline?: RawPipelineExtension;
  clickhouseRoutes?: ClickHouseRoutesFactory;
  rawClickHouseClient?: RawClickHouseClientFactory;
  composeRawQueue?: (
    input: RawQueueComposition,
  ) => Promise<RawQueueRuntime | undefined>;
  rolePlan?: ReturnType<typeof rolePlanOf>;
  composeObserverQueue?: (
    input: RawQueueComposition,
  ) => ObserverQueueRuntime | undefined;
  /**
   * Where the raw-event queue answers, for a test or a local queue
   * (ElasticMQ); from `RAW_QUEUE_*` and the task's role otherwise.
   */
  rawQueueSqs?: Pick<SqsSettings, 'endpoint' | 'credentials'>;
  /** The raw bucket's store, for a test; from `RAW_BUCKET` otherwise. */
  rawBucketStore?: BlobStore;
  config: ApiConfig;
  database: DatabaseRuntime;
  /**
   * The Brand Vault's outside research services; from their keys unless a
   * test hands in its own.
   */
  researchProviders?: ResearchProviders;
  /**
   * Each Brand Vault question's adapter; from the providers' keys unless a
   * test hands in its own.
   */
  brandVaultModels?: BrandVaultModels;
  onboarding?: ReturnType<typeof createOnboardingService>;
  logger?: Logger;
  telemetry?: Telemetry;
  ordinaryRouteDeadlineMs?: number;
  inngestClient?: Inngest;
  inngestFunctions?: InngestFunction.Like[];
  /**
   * The products built on Core (`ApiExtension`): the hosted product hands in
   * its own from the Cloud entry point. Core runs with none.
   */
  extensions?: readonly ApiExtension[];
  authTenant?: AuthTenantDependencies;
  /** The hosted product's WorkOS sign-in, from the Cloud entry point. */
  externalAuthTenant?: ExternalAuthTenantFactory;
  /** Core sign-in's mail, for a test; SMTP from `SMTP_*` otherwise. */
  localAuthMailer?: LocalAuthMailer;
  locateAddress?: IpLocationLookup;
  /** Where a visitor's address is looked up before it is scanned, and research's surface hosts; DNS unless a test passes its own. */
  addressResolver?: AddressResolver;
  /**
   * Where agent journeys run; Vercel Sandbox, from the journeys' settings,
   * unless a test hands in its own.
   */
  journeySandboxes?: JourneySandboxes;
  /**
   * Where brand discovery's attempts run; Vercel Sandbox, from the discovery
   * settings, unless a test hands in its own.
   */
  discoverySandboxes?: DiscoverySandboxes;
  /**
   * Where capture requests are read on `sandbox`; Vercel Sandbox, from the
   * capture settings, unless a test hands in its own.
   */
  captureSandboxes?: CaptureSandboxes;
  workerBatchFactory?: WorkerBatchFactory;
  blobStoreFactory?: BlobStoreFactory;
  blobStoreFactoryModule?: string;
  /** Slack, Linear and GitHub, from their settings, unless a test hands in its own. */
  integrationVendors?: Partial<Record<IntegrationProvider, IntegrationVendor>>;
  /**
   * What SDK setup reads GitHub with; the GitHub App, from its settings,
   * unless a test hands in its own.
   */
  sdkSetupGithub?: SdkSetupGithubAccess;
  /**
   * What a run's default persona speaks through; Workers AI, from the
   * persona's settings, unless a test hands in its own.
   */
  personaChat?: PersonaChat;
  /** What picks the persona's choice; Claude, from its key, unless a test hands in its own. */
  personaChooser?: PersonaChooser;
  /** Brand discovery's inbox for getting in; AgentMail, from its key, unless a test hands in its own. */
  personaInbox?: SimulationInbox;
  /**
   * What Ask Agentrail's answers are written with; Anthropic, from its key,
   * unless a test hands in its own.
   */
  askAgentrailModel?: AskAgentrailModel;
  /**
   * Where Ask Agentrail's answer job reads the catalog's handlers from; a
   * new slot, unless a test hands in its own to read what the build filled.
   */
  askAgentrailHandlers?: ToolHandlerSlot;
}

/**
 * The settled store the linker's hot-window prune reads, behind its port:
 * the hosted product's ClickHouse.
 */
function settledJourneyReaderOf(reader: RawStoreReader): SettledJourneyReader {
  return createClickHouseSettledJourneysReader(reader);
}

export type BuildAppOptions = AppOptions &
  (
    | {
        backendJourneyRecorder?: BackendJourneyRecorder;
        shadowJourneyRecorder?: never;
      }
    | {
        shadowJourneyRecorder?: ShadowJourneyRecorder;
        backendJourneyRecorder?: never;
      }
  );

/**
 * How long a visitor's address may take to look up in DNS before they are
 * asked to try again: the collector's own DNS timeout (`DNS_TIMEOUT_MS`).
 */
const ADDRESS_LOOKUP_TIMEOUT_MS = 5_000;

/**
 * The hosted entry point supplies this factory to build its WorkOS sign-in
 * from the deployment's settings. Core depends only on the factory.
 */
export type ExternalAuthTenantFactory = (input: {
  readonly config: ApiConfig;
  readonly inngestClient: Inngest;
}) => AuthTenantDependencies;

/** Signs up a new account's Slack notice, where it is configured. */
export function signupNoticesOf(
  config: ApiConfig,
  inngestClient: Inngest,
): Pick<AuthTenantDependencies, 'signups'> {
  return config.signupSlack
    ? {
        signups: {
          publisher: createInngestSignupPublisher(inngestClient),
          sender: createSlackWebhookSignupNoticeSender({
            ...config.signupSlack,
            environment: config.appEnv,
          }),
        },
      }
    : {};
}

/** Core's own P-256 signing key for the MCP sign-in server, as config holds one. */
function signingJwkOf(
  jwk: ReturnType<typeof deriveLocalAuthKeys>['oauthSigningJwk'],
): OwnSignInServerConfig['signingJwk'] {
  if (
    jwk.kty !== 'EC' ||
    jwk.crv !== 'P-256' ||
    jwk.x === undefined ||
    jwk.y === undefined ||
    jwk.d === undefined
  ) {
    throw new InvariantViolationError(
      'The derived MCP sign-in key is not a private P-256 key',
    );
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
    d: jwk.d,
    kid: jwk.kid,
    use: 'sig',
    alg: 'ES256',
  };
}

/**
 * Core's own sign-in (`AUTH_PROVIDER=local`): the directory, the session
 * tokens and the sign-in routes all over PostgreSQL, mail over SMTP, and,
 * in self-hosted mode or when `MCP_RESOURCE` is configured, Core's own sign-in
 * server for MCP hosts and the CLI. No outside provider, webhook or reconciliation.
 */
function createLocalAuthTenant(input: {
  readonly config: ApiConfig;
  readonly local: LocalAuthConfig;
  readonly inngestClient: Inngest;
  readonly database: DatabaseRuntime;
  readonly mailer: LocalAuthMailer | undefined;
  readonly reportFailure: (error: Error) => void;
}): AuthTenantDependencies {
  const { config, local, inngestClient, database } = input;
  const keys = deriveLocalAuthKeys(local.sessionSecret);
  const smtp = local.smtp;
  let mailer = input.mailer;
  if (mailer === undefined) {
    if (smtp === undefined) {
      throw new ConfigurationError(
        'SMTP_HOST and SMTP_FROM are required with AUTH_PROVIDER=local',
      );
    }
    mailer = createSmtpMailer(smtp);
  }
  const connectedApps = local.connectedApps;
  return {
    accessTokenVerifier: createSessionTokenVerifier({
      database: database.db,
      key: keys.session,
    }),
    externalAuth: createLocalIdentityDirectory({
      database: database.db,
      invitationKey: keys.invitation,
      webAppUrl: local.webAppUrl,
    }),
    localAuth: createLocalAuthService({
      database: database.db,
      mailer,
      sessionKey: keys.session,
      webAppUrl: local.webAppUrl,
      cookiePolicy: local.cookiePolicy,
      allowSignups: local.allowSignups,
      reportFailure: input.reportFailure,
    }),
    invitationNotifier: createSmtpInvitationNotifier(mailer),
    ...signupNoticesOf(config, inngestClient),
    ...(connectedApps
      ? {
          mcp: {
            resource: connectedApps.resource,
            readOnlyResource: connectedApps.readOnlyResource,
            authorizationServer: new URL(connectedApps.resource).origin,
            webAppUrl: connectedApps.webAppUrl,
            scope: 'mcp',
            ownServer: {
              signingJwk:
                connectedApps.signingJwk ?? signingJwkOf(keys.oauthSigningJwk),
              cookieKeys: connectedApps.cookieKeys ?? keys.oauthCookieKeys,
              cliClientId: connectedApps.cliClientId,
            },
            registeredDeviceClients: true,
            allowedOrigins: config.corsAllowedOrigins,
            cliEnvironment: null,
          },
        }
      : {}),
  };
}

function createConfiguredAuthTenant(input: {
  readonly config: ApiConfig;
  readonly inngestClient: Inngest;
  readonly database: DatabaseRuntime;
  readonly externalAuthTenant: ExternalAuthTenantFactory | undefined;
  readonly localAuthMailer: LocalAuthMailer | undefined;
  readonly reportFailure: (error: Error) => void;
}): AuthTenantDependencies | undefined {
  const { config } = input;
  if (config.localAuth) {
    return createLocalAuthTenant({
      config,
      local: config.localAuth,
      inngestClient: input.inngestClient,
      database: input.database,
      mailer: input.localAuthMailer,
      reportFailure: input.reportFailure,
    });
  }
  if (!config.externalAuth) return undefined;
  if (!input.externalAuthTenant) {
    throw new ConfigurationError(
      'WorkOS sign-in requires the Cloud API entry point; set AUTH_PROVIDER=local for Core',
    );
  }
  return input.externalAuthTenant({
    config,
    inngestClient: input.inngestClient,
  });
}

/**
 * Each outside research service exists only when its key does: Parallel
 * answers the alternatives question, Exa the wording search and its copies
 * of refused pages. A question with no service is
 * put and not answered.
 */
function composeResearchProviders(config: ApiConfig): ResearchProviders {
  const keys: Partial<BrandResearchConfig> = config.brandResearch ?? {};
  return {
    ...(keys.parallelApiKey
      ? {
          alternatives: createParallelAlternatives({
            apiKey: keys.parallelApiKey,
          }),
        }
      : {}),
    ...(keys.exaApiKey
      ? {
          wordings: createExaWordingSearch({ apiKey: keys.exaApiKey }),
          pageCopies: createExaPageCopy({ apiKey: keys.exaApiKey }),
        }
      : {}),
  };
}

function composeOnboarding(
  database: DatabaseRuntime,
  inngestClient: Inngest,
  authTenant: AuthTenantDependencies | undefined,
  brandVault: BrandVaultRuntime | undefined,
) {
  return createOnboardingService({
    database: database.db,
    ...(brandVault
      ? { publisher: createOnboardingStagePublisher(inngestClient) }
      : {}),
    ...(authTenant?.now ? { now: authTenant.now } : {}),
  });
}

function validateOrdinaryRouteDeadline(
  config: ApiConfig,
  deadlineMs: number | undefined,
): void {
  if (deadlineMs === undefined) return;
  if (
    config.appEnv !== 'test' ||
    !Number.isInteger(deadlineMs) ||
    deadlineMs <= 0
  ) {
    throw new ConfigurationError(
      'ordinaryRouteDeadlineMs is a positive test-only override',
    );
  }
}

/**
 * Built once whenever the integrations settings exist, which `loadConfig`
 * always produces: the routes, the webhook receivers and the two functions
 * share the vendors and the services, and with no vendor configured the
 * page still lists each vendor as not available.
 */
function composeIntegrations(
  config: ApiConfig,
  database: DatabaseRuntime,
  inngest: Inngest,
  vendorsOverride:
    Partial<Record<IntegrationProvider, IntegrationVendor>> | undefined,
  reportFailure: (error: Error) => void,
  repositoryClaims: ReturnType<typeof repositoryClaimsOf>,
) {
  const settings = config.integrations;
  if (!settings) return undefined;
  const vendors = vendorsOverride ?? createIntegrationVendors(settings);
  const publisher = createIntegrationEventPublisher(inngest);
  // Journey alerts' Slack messages and the alert channel's list, where the
  // Slack app is configured.
  const slackMessenger =
    settings.slack && vendors.slack
      ? createSlackMessenger({ requestTimeoutMs: settings.requestTimeoutMs })
      : undefined;
  return {
    publisher,
    service: createIntegrationService({
      database: database.db,
      vendors,
      tokenKey: settings.tokenKey,
      webAppUrl: settings.webAppUrl,
      brandVault: { publisher, reportFailure },
      ...(slackMessenger ? { slack: slackMessenger } : {}),
    }),
    ...(slackMessenger && settings.webAppUrl !== undefined
      ? {
          journeyAlertsSlack: {
            messenger: slackMessenger,
            tokenKey: settings.tokenKey,
            webAppUrl: settings.webAppUrl,
          } satisfies SlackAlerts,
        }
      : {}),
    system: createIntegrationSystemService({
      database: database.db,
      vendors,
      tokenKey: settings.tokenKey,
    }),
    webhookService: createIntegrationWebhookService({
      database: database.db,
      vendors,
      publisher,
      handoffTimeoutMs: INTEGRATION_WEBHOOK_HANDOFF_TIMEOUT_MS,
      // A repository's push reaches the hosting events only where an
      // extension claims the repository.
      ...(repositoryClaims ? { hasHostedServerForRepo: repositoryClaims } : {}),
    }),
    // What a Brand Vault run reads a workspace's GitHub files and releases
    // with, where the GitHub App is configured.
    ...(settings.github
      ? {
          github: createGithubSourceReader({
            ...settings.github,
            requestTimeoutMs: settings.requestTimeoutMs,
          }),
        }
      : {}),
  };
}

/** What PR checks reach GitHub and the public web with. */
interface PrCheckRuntime {
  readonly github: GithubPullRequests;
  readonly web: PrCheckWeb;
  readonly webAppUrl: string;
}

/** PR checks run where the GitHub App is configured; nowhere else. */
function prCheckRuntimeOf(
  config: ApiConfig,
  addressResolver: AddressResolver,
): PrCheckRuntime | undefined {
  const settings = config.integrations;
  // The details link of every check run is its page in the web app.
  if (settings?.github === undefined || settings.webAppUrl === undefined)
    return undefined;
  return {
    github: createGithubPullRequests({
      ...settings.github,
      requestTimeoutMs: settings.requestTimeoutMs,
    }),
    web: createPrCheckWeb({
      requestTimeoutMs: settings.requestTimeoutMs,
      addresses: addressResolver,
    }),
    webAppUrl: settings.webAppUrl,
  };
}

/**
 * What SDK setup reads GitHub with:
 * the GitHub App's setup calls, each scoped to one repository, and the
 * installation-wide reader that lists repositories. Where the App is not
 * configured, none: `loadConfig` refuses the switch on without it.
 */
function sdkSetupGithubOf(
  config: ApiConfig,
  injected: SdkSetupGithubAccess | undefined,
): SdkSetupGithubAccess | undefined {
  if (injected) return injected;
  const settings = config.integrations;
  if (settings?.github === undefined) return undefined;
  const app = {
    ...settings.github,
    requestTimeoutMs: settings.requestTimeoutMs,
  };
  return {
    setup: createGithubSdkSetup(app),
    sources: createGithubSourceReader(app),
  };
}

/** WorkOS's webhook hand-off bound, reused for the vendors' (5 seconds). */
const INTEGRATION_WEBHOOK_HANDOFF_TIMEOUT_MS = 5_000;

function composeAuthTenant(
  configured: AuthTenantDependencies | undefined,
  database: DatabaseRuntime,
  integrationPublisher: IntegrationEventPublisher | undefined,
  reportFailure: (error: Error) => void,
  recordJourneyStep: AuthJourneySteps | undefined,
  cancelBrandVaultRuns: ReturnType<typeof createBrandVaultRunCanceller>,
) {
  const identityMirror = configured?.identityMirror;
  if (!configured?.authEventPublisher || !identityMirror) return configured;
  const authEventService = createAuthEventService({
    database: database.db,
    externalAuth: identityMirror,
    publisher: configured.authEventPublisher,
    ...(configured.authEmails
      ? { authEmails: configured.authEmails.publisher }
      : {}),
    ...(integrationPublisher
      ? { integrations: { publisher: integrationPublisher, reportFailure } }
      : {}),
    ...(recordJourneyStep ? { recordJourneyStep } : {}),
    cancelBrandVaultRuns: (...args) => cancelBrandVaultRuns(...args),
    ...(configured.now ? { now: configured.now } : {}),
    ...(configured.webhookHandoffTimeoutMs
      ? { handoffTimeoutMs: configured.webhookHandoffTimeoutMs }
      : {}),
  });
  return { ...configured, authEventService };
}

/** Brand discovery's attempts, where its settings are set. */
interface BrandAttemptsRuntime {
  readonly attempts: AttemptService;
  /** The recorder's time after the agent's budget, in milliseconds. */
  readonly marginMs: number;
  /** Getting in's function needs the inbox. */
  readonly inbox: SimulationInbox | undefined;
  /** The kinds the attempt service runs, read again by the operators' list. */
  readonly kinds: AttemptKinds;
  /** Decrypts stored logins and keys (the test credential key). */
  readonly tokenKey: Buffer;
  /** The simulations' record store, where attempt records are. */
  readonly records: BlobStore;
}

function workerPool(
  config:
    | {
        region: string;
        jobQueue: string;
        jobDefinition: string;
        capacity: number;
      }
    | undefined,
  factory: WorkerBatchFactory | undefined,
): WorkerPool | undefined {
  if (!config) return undefined;
  if (!factory)
    throw new ConfigurationError(
      'A configured worker pool requires a worker batch adapter',
    );
  return { batch: factory(config), capacity: config.capacity };
}

function effectiveInngestFunctions(
  explicit: InngestFunction.Like[] | undefined,
  configured: AuthTenantDependencies | undefined,
  inngest: Inngest,
  database: DatabaseRuntime,
  simulations: ApiConfig['simulations'],
  simulationRuntime: SimulationRuntime | undefined,
  judging: ApiConfig['judging'],
  readiness: ApiConfig['readiness'],
  scoringEngineCapacity: 1 | 2,
  agentJourneys: AgentJourneyServices | undefined,
  customerIo: ApiConfig['customerIo'],
  smtp: LocalAuthConfig['smtp'],
  brandVault: BrandVaultRuntime | undefined,
  generation: GenerationRuntime | undefined,
  telemetry: Telemetry,
  integrationSystem: IntegrationSystemService | undefined,
  commitSha: string | undefined,
  linkCapacity: number,
  journeyLinking: ApiConfig['journeyLinking'],
  linkingEngine: LinkingEngine,
  askAgentrail: AskAgentrailRuntime | undefined,
  prChecks: PrCheckRuntime | undefined,
  sdkSetup: {
    readonly github: SdkSetupGithubAccess | undefined;
    readonly setup: ApiConfig['sdkSetup'];
    readonly attempts: ApiConfig['sdkSetupAttempts'];
    readonly events: SdkSetupAttemptEvents;
  },
  journeyAlertsSlack: SlackAlerts | undefined,
  brandAttempts: BrandAttemptsRuntime | undefined,
  brandCaptures: BrandCapturesRuntime | undefined,
  cloudRawPipeline: RawPipelineExtension | undefined,
  rawArchiveStore: DeletableBlobStore | undefined,
  rawRetention: ApiConfig['rawRetention'],
  rawQueue: RawQueueRuntime | undefined,
  rawReaders: {
    readonly linker: RawClickHouseClient | undefined;
    readonly maintain: RawClickHouseClient | undefined;
    readonly dashboard: RawStoreReader | undefined;
  },
  rawPipeline: RawPipelineSettings,
  extensionJobs: readonly InngestFunction.Like[],
  workerBatchFactory: WorkerBatchFactory | undefined,
  blobStoreFactory: BlobStoreFactory,
  blobStoreFactoryModule: string | undefined,
  localReadinessPool: WorkerPool | undefined,
): InngestFunction.Like[] {
  if (explicit) return [...explicit, ...extensionJobs];
  const alertsPass = createJourneyAlertsPassService({
    database: database.db,
    rawReader: rawReaders.dashboard,
    queue: rawQueue?.backlog ?? noQueueBacklogProbe,
    ...(configured?.now ? { now: configured.now } : {}),
  });
  const attemptSet = brandAttempts
    ? brandAttemptFunctionSet({
        inngest,
        attempts: brandAttempts.attempts,
        marginMs: brandAttempts.marginMs,
        telemetry,
        gettingIn: {
          database: database.db,
          inbox: brandAttempts.inbox,
          tokenKey: brandAttempts.tokenKey,
        },
      })
    : undefined;
  // The provider's projector and reconciliation where there is one; Core's
  // own directory has its operation recovery and invitation expiry alone.
  const mirror =
    configured?.authEventService && configured.identityMirror
      ? {
          identityMirror: configured.identityMirror,
          authEventService: configured.authEventService,
        }
      : undefined;
  const functions =
    configured && (mirror || configured.localAuth)
      ? createAuthTenantFunctions({
          inngest,
          database: database.db,
          externalAuth: configured.externalAuth,
          ...(mirror ? { mirror } : {}),
          telemetry,
          gettingIn: createGettingInRequestedPublisher(inngest),
          ...(brandAttempts?.inbox ? { agentInbox: brandAttempts.inbox } : {}),
          ...(configured.invitationNotifier
            ? { invitationNotifier: configured.invitationNotifier }
            : {}),
          ...(configured.signups
            ? { signupNotices: configured.signups.sender }
            : {}),
          ...(configured.authEmails
            ? {
                authEmails: {
                  issued: configured.authEmails.issued,
                  emailSender: customerIo
                    ? createCustomerIoEmailSender(customerIo)
                    : undefined,
                },
              }
            : {}),
          ...(configured.now ? { now: configured.now } : {}),
        })
      : [];
  functions.push(
    ...simulationFunctions(
      inngest,
      database,
      simulations,
      simulationRuntime,
      judging,
      telemetry,
      configured?.now,
      readiness?.models.providers,
      workerPool(simulations?.batch, workerBatchFactory),
    ),
    // PR checks start the engine's tests and read recent runs' records, so
    // they run where simulations do, with the GitHub App configured.
    ...(prChecks &&
    simulations &&
    simulationRuntime?.store &&
    simulationRuntime.snapshots
      ? createPrCheckFunctions({
          inngest,
          wakeRunner: simulations.batch
            ? createRunnerWorkPublisher(inngest, telemetry)
            : undefined,
          database: database.db,
          snapshots: simulationRuntime.snapshots,
          records: {
            database: database.db,
            store: simulationRuntime.store,
            storageProfile: simulations.recordStorageProfile,
          },
          timeBudgetSeconds: simulations.timeBudgetSeconds,
          github: prChecks.github,
          web: prChecks.web,
          webAppUrl: prChecks.webAppUrl,
          ...(configured?.now ? { now: configured.now } : {}),
        })
      : []),
    // SDK setup's discovery, where the GitHub App is configured.
    ...(sdkSetup.github
      ? createSdkSetupFunctions({
          inngest,
          database: database.db,
          github: sdkSetup.github.setup,
          snapshots: simulationRuntime?.snapshots,
          setup: sdkSetup.setup,
          caps: sdkSetup.attempts?.caps ?? SDK_SETUP_CAPS,
          events: sdkSetup.events,
          pool: workerPool(sdkSetup.attempts?.batch, workerBatchFactory),
          store: simulationRuntime?.store,
          telemetry,
          ...(configured?.now ? { now: configured.now } : {}),
        })
      : []),
    ...brandVaultFunctions(
      inngest,
      database,
      brandVault,
      telemetry,
      configured,
      brandCaptures?.path,
      simulations?.batch
        ? createRunnerWorkPublisher(inngest, telemetry)
        : undefined,
      brandAttempts && attemptSet?.gettingIn && attemptSet.keys
        ? {
            attempts: brandAttempts.attempts,
            functions: {
              attempt: attemptSet.attempt,
              gettingIn: attemptSet.gettingIn,
              keys: attemptSet.keys,
            },
            tokenKey: brandAttempts.tokenKey,
            records: brandAttempts.records,
            heldWaitMs:
              longestAttemptBudgetMs(brandAttempts.kinds) +
              2 * brandAttempts.marginMs,
          }
        : undefined,
    ),
    ...(brandVault && generation
      ? createWorkflowFunctions({
          inngest,
          database: database.db,
          vaultStore: brandVault.store,
          overlays: generation.overlays,
          modelsFor: (attribution) =>
            recordedSetupGenerationModels(
              {
                drafting: generation.draftingModel,
                scenario: generation.scenarioModel,
                askCheck: generation.askCheckModel,
              },
              {
                record: createModelCallRecorder({ database: database.db }),
                attribution,
              },
            ),
          scenarioModelId: generation.scenarioModelId,
          askCheckModelId: generation.askCheckModelId,
          discoveryRegistered: generation.discoveryRegistered,
          ...(generation.fromAttempts === undefined
            ? {}
            : { fromAttempts: generation.fromAttempts }),
          telemetry,
          onboarding: generation.onboarding,
          ...(configured?.now ? { now: configured.now } : {}),
        })
      : []),
    ...(readiness
      ? createAgentReadinessFunctions({
          capturePath: brandCaptures?.path ?? 'worker',
          inngest,
          database: database.db,
          readiness,
          scoringEngineCapacity,
          blobStoreFactory,
          ...(blobStoreFactoryModule ? { blobStoreFactoryModule } : {}),
          pool:
            localReadinessPool ??
            workerPool(readiness.batch, workerBatchFactory),
          telemetry,
          ...(agentJourneys ? { journeys: agentJourneys.start } : {}),
          ...(configured?.now ? { now: configured.now } : {}),
        })
      : []),
    ...(agentJourneys
      ? createAgentJourneyFunctions({
          inngest,
          journeys: agentJourneys,
          timeLimitMs: JOURNEY_SANDBOX_TIME_LIMIT_MS,
          telemetry,
        })
      : []),
    ...(attemptSet ? attemptSet.all : []),
    ...(brandCaptures?.captures
      ? createBrandCaptureFunctions({
          inngest,
          captures: brandCaptures.captures,
          telemetry,
        })
      : []),
    ...(configured?.mcp?.ownServer
      ? createSignInFunctions({ inngest, database: database.db, telemetry })
      : []),
    ...createNotificationFunctions({
      inngest,
      smtp: !customerIo && smtp ? createSmtpSend(smtp) : undefined,
      ...(customerIo ? { customerIo } : {}),
    }),
    ...createOnboardingFunctions({ inngest, database: database.db }),
    ...(integrationSystem
      ? createIntegrationFunctions({
          inngest,
          system: integrationSystem,
          telemetry,
        })
      : []),
    ...createPluginPerformanceFunctions({
      inngest,
      database: database.db,
      telemetry,
      now: configured?.now,
    }),
    ...createConnectorUsageFunctions({
      inngest,
      database: database.db,
      rawReader: rawReaders.dashboard,
      // The queue's own age where there is one; nothing waits otherwise.
      queue: rawQueue?.backlog ?? noQueueBacklogProbe,
      telemetry,
    }),
    ...createJourneyLinkingFunctions({
      engine: linkingEngine,
      alertsDue: alertsPass,
      inngest,
      database: database.db,
      rawReader: rawReaders.linker,
      ...(rawReaders.linker !== undefined
        ? {
            settledFlush: {
              writer: createClickHouseSettledJourneysWriter(rawReaders.linker),
              // What the hot-window prune checks rows against before it
              // deletes them from PostgreSQL.
              pruneReader: settledJourneyReaderOf(rawReaders.linker),
              // The queue's own age where there is one; nothing waits otherwise.
              queueBacklog: rawQueue?.backlog ?? noQueueBacklogProbe,
            },
          }
        : {}),
      ...(rawReaders.maintain !== undefined
        ? {
            clickhouseCutover: {
              writer: createClickHouseSettledJourneysWriter(
                rawReaders.maintain,
              ),
              reader: createClickHouseSettledJourneysReader(
                rawReaders.maintain,
              ),
            },
          }
        : {}),
      telemetry,
      commitSha,
      capacity: linkCapacity,
      runLimits: journeyLinking,
      now: configured?.now,
    }),
    ...(cloudRawPipeline && rawReaders.maintain
      ? cloudRawPipeline.cutoverFunctions({
          inngest,
          database: database.db,
          writer: createClickHouseSettledJourneysWriter(rawReaders.maintain),
          reader: createClickHouseSettledJourneysReader(rawReaders.maintain),
          queueBacklog: rawQueue?.backlog ?? noQueueBacklogProbe,
          settings: rawPipeline,
          now: configured?.now,
        })
      : []),
    ...createAgentToolAnalyticsFunctions({
      inngest,
      database: database.db,
    }),
    ...(rawArchiveStore && cloudRawPipeline
      ? cloudRawPipeline.archiveFunctions({
          inngest,
          database: database.db,
          telemetry,
          store: rawArchiveStore,
          // The queue's own age where there is one; nothing waits otherwise.
          queue: rawQueue?.backlog ?? noQueueBacklogProbe,
          rawReader: rawReaders.linker ?? rawReaders.dashboard,
          commitSha,
          now: configured?.now,
        })
      : []),
    ...(rawRetention?.enabled
      ? createRawRetentionFunctions({
          inngest,
          database: database.db,
          telemetry,
          // The queue's own age where there is one; nothing waits otherwise.
          queue: rawQueue?.backlog ?? noQueueBacklogProbe,
          archived: rawArchiveStore !== undefined,
          dryRun: rawRetention.dryRun,
          now: configured?.now,
        })
      : []),
    ...(cloudRawPipeline && rawQueue && rawReaders.linker
      ? cloudRawPipeline.queueFunctions({
          inngest,
          database: database.db,
          telemetry,
          rawEvents: rawQueue.events,
          queue: rawQueue.backlog,
          reader: rawReaders.linker,
          now: configured?.now,
        })
      : []),
    ...createJourneyAlertsFunctions({
      wakeRunner: simulations?.batch
        ? createRunnerWorkPublisher(inngest, telemetry)
        : undefined,
      inngest,
      database: database.db,
      rawReader: rawReaders.dashboard,
      pass: alertsPass,
      telemetry,
      slack: journeyAlertsSlack,
      replays:
        simulations && simulationRuntime?.snapshots
          ? {
              snapshots: simulationRuntime.snapshots,
              timeBudgetSeconds: simulations.timeBudgetSeconds,
            }
          : undefined,
      now: configured?.now,
    }),
    ...(askAgentrail
      ? createAskAgentrailFunctions({
          inngest,
          database: database.db,
          model: askAgentrail.model,
          live: createConversationLive(inngest),
          handlers: askAgentrail.handlers,
          telemetry,
        })
      : []),
    ...extensionJobs,
  );
  return functions;
}

/**
 * What generation runs with, where the Brand Vault runs, generation's key is
 * set and the record store opened: the drafting model and its settings, the
 * record store overlay files go to, and onboarding, which shows a failed
 * generation's retry.
 */
interface GenerationRuntime {
  /** The adapter for `WORKFLOW_MODEL`. */
  readonly draftingModel: SetupGenerationModel;
  /** The adapter for `SETUP_GENERATION_MODEL`. */
  readonly scenarioModel: SetupGenerationModel;
  /** `SETUP_GENERATION_MODEL`. */
  readonly scenarioModelId: string;
  /** The adapter for `SCENARIO_ASK_CHECK_MODEL`. */
  readonly askCheckModel: SetupGenerationModel;
  /** `SCENARIO_ASK_CHECK_MODEL`'s model id. */
  readonly askCheckModelId: string;
  /** Brand discovery's settings are set: workflow asks wait for its attempts. */
  readonly discoveryRegistered: boolean;
  /** Where discovery is registered and a job attempt can be read: workflows from attempts. */
  readonly fromAttempts?: {
    readonly records: RecordStorage;
    readonly jobHosts: (
      row: Parameters<NonNullable<AttemptKinds['job']>['productHostsOf']>[0],
    ) => Promise<readonly string[]>;
  };
  readonly overlays: BlobStore;
  readonly onboarding: ReturnType<typeof createOnboardingService>;
}

/**
 * What the Brand Vault's functions run with, where readiness runs and the
 * Anthropic key is set: readiness's store (the worker captures into it), the
 * model extraction and match questions are asked with, the providers whose
 * keys are set, and the GitHub reader where the GitHub App is configured.
 */
/** Where capture requests are read, and the sandbox path's service where its image is set. */
interface BrandCapturesRuntime {
  readonly path: CapturePath;
  readonly captures?: CaptureSandboxService;
}

interface BrandVaultRuntime {
  readonly probeRunnerAvailable: () => Promise<boolean>;
  readonly store: BlobStore;
  readonly models: BrandVaultModels;
  readonly providers: ResearchProviders;
  /** The alternatives question's processor, from configuration. */
  readonly alternativesProcessor: AlternativesProcessor;
  readonly github?: GithubSourceReader;
  /** DNS, where research looks up the company's surface hosts no URL named. */
  readonly addresses: AddressResolver;
  /** context.dev's scrape, for own pages the site refuses, where its key is set. */
  readonly blockedPages?: BlockedPageReader;
  /** Wikidata's public API: no key, so always there. */
  readonly wikidata: WikidataEntityLookup;
}

/**
 * Inngest's REST API for run status, at the address, key and environment the
 * client itself resolved: Inngest Cloud with the signing key deployed, the
 * Dev Server locally (a second local stack's `INNGEST_API_BASE_URL` too).
 * Absent where the client has neither, as in tests, which run no Inngest.
 */
function inngestRunsOf(inngest: Inngest): { runs?: InngestRuns } {
  const { signingKey } = inngest;
  if (inngest.mode !== 'dev' && signingKey === undefined) return {};
  return {
    runs: createInngestRuns({
      baseUrl: inngest.apiBaseUrl,
      ...(signingKey === undefined ? {} : { signingKey }),
      ...(inngest.env === null ? {} : { env: inngest.env }),
    }),
  };
}

/**
 * The adapter for a question's model, picked once at startup from the
 * provider its model names. Each adapter talks to its one provider; nothing
 * past this point branches on a provider.
 */
function adapterFor<Model>(
  model: QuestionModel,
  adapters: Readonly<Record<QuestionModel['provider'], Model>>,
): Model {
  return adapters[model.provider];
}

/**
 * Where a provider's credentials are not set, a question whose model is that
 * provider's fails as refused, naming the setting, and never goes to another
 * provider.
 */
function notConfigured(
  provider: 'openai' | 'azure',
  setting: string,
): BrandVaultModel & SetupGenerationModel {
  return {
    provider,
    ask: (): Promise<never> =>
      Promise.reject(
        new ModelProviderError(provider, false, `${setting} is not set`, null),
      ),
  };
}

/** What an OpenAI-API adapter needs to ask OpenAI itself, or why it cannot. */
function openAiOf(providers: ModelProvidersConfig | undefined) {
  return providers?.openaiApiKey
    ? {
        provider: 'openai' as const,
        baseUrl: OPENAI_BASE_URL,
        apiKey: providers.openaiApiKey,
        requestTimeoutMs: providers.requestTimeoutMs,
      }
    : { notSet: 'OPENAI_API_KEY' };
}

/** What an OpenAI-API adapter needs to ask Azure OpenAI, or why it cannot. */
function azureOpenAiOf(providers: ModelProvidersConfig | undefined) {
  if (!providers?.azureOpenAiBaseUrl)
    return { notSet: 'AZURE_OPENAI_BASE_URL' };
  if (!providers.azureOpenAiApiKey) return { notSet: 'AZURE_OPENAI_API_KEY' };
  return {
    provider: 'azure' as const,
    baseUrl: providers.azureOpenAiBaseUrl,
    apiKey: providers.azureOpenAiApiKey,
    requestTimeoutMs: providers.requestTimeoutMs,
  };
}

/**
 * A configured question's adapter, model id and layout, all from its route's
 * provider: Anthropic's guide puts the documents first, OpenAI's (Azure's
 * too) a developer message. The provider stops here.
 */
function roleOf(
  model: QuestionModel,
  adapters: Readonly<Record<QuestionModel['provider'], BrandVaultModel>>,
): BrandVaultRole {
  return {
    model: adapterFor(model, adapters),
    modelId: model.id,
    layout:
      model.provider === 'anthropic' ? 'documents_first' : 'developer_message',
  };
}

/** Each Brand Vault question's adapter, from its model. */
export function brandVaultModelsOf(
  anthropicApiKey: string,
  providers: ModelProvidersConfig,
  roles: BrandResearchConfig['models'],
): BrandVaultModels {
  const openai = openAiOf(providers);
  const azure = azureOpenAiOf(providers);
  const adapters = {
    anthropic: createBrandVaultModel({ apiKey: anthropicApiKey }),
    openai:
      'notSet' in openai
        ? notConfigured('openai', openai.notSet)
        : createOpenAiBrandVaultModel(openai),
    azure:
      'notSet' in azure
        ? notConfigured('azure', azure.notSet)
        : createOpenAiBrandVaultModel(azure),
  };
  return {
    profile: adapterFor(PROFILE_MODEL, adapters),
    siteReader: roleOf(roles.siteReader, adapters),
    jobLister: roleOf(roles.jobLister, adapters),
    steps: adapterFor(STEPS_MODEL, adapters),
    resolve: adapterFor(RESOLVE_MODEL, adapters),
    extraction: adapterFor(EXTRACTION_MODEL, adapters),
  };
}

/**
 * Generation's adapters, from each question's model: the workflow drafts'
 * `WORKFLOW_MODEL`, the scenario questions' `SETUP_GENERATION_MODEL`.
 */
export function generationModelsOf(
  setupGeneration: SetupGenerationConfig,
  providers: ModelProvidersConfig | undefined,
): Pick<
  GenerationRuntime,
  'draftingModel' | 'scenarioModel' | 'askCheckModel'
> {
  const openai = openAiOf(providers);
  const azure = azureOpenAiOf(providers);
  const adapters = {
    anthropic: createSetupGenerationModel({
      apiKey: setupGeneration.apiKey,
      maxTokens: setupGeneration.maxTokens,
    }),
    openai:
      'notSet' in openai
        ? notConfigured('openai', openai.notSet)
        : createOpenAiSetupGenerationModel(openai),
    azure:
      'notSet' in azure
        ? notConfigured('azure', azure.notSet)
        : createOpenAiSetupGenerationModel(azure),
  };
  return {
    draftingModel: adapterFor(WORKFLOW_MODEL, adapters),
    scenarioModel: adapterFor(setupGeneration.model, adapters),
    askCheckModel: adapterFor(setupGeneration.askCheckModel, adapters),
  };
}

/**
 * Where readiness runs, its captures being the readiness worker's, stored
 * with its evidence, and where the Anthropic key is set (or a test hands in
 * its own model).
 */
async function composeBrandVault(
  config: ApiConfig,
  injected: {
    readonly models: BrandVaultModels | undefined;
    readonly providers: ResearchProviders | undefined;
    readonly integrations: { readonly github?: GithubSourceReader } | undefined;
    readonly addresses: AddressResolver;
    readonly blobStoreFactory: BlobStoreFactory;
  },
): Promise<BrandVaultRuntime | undefined> {
  if (!config.readiness) return undefined;
  const providers = config.readiness.models.providers;
  const apiKey = providers.anthropicApiKey;
  const models =
    injected.models ??
    (apiKey && config.brandResearch
      ? brandVaultModelsOf(apiKey, providers, config.brandResearch.models)
      : undefined);
  if (!models) return undefined;
  const runnerHost = config.simulations?.runnerHost;
  return {
    // Compose may retain the catalogue after the runner has stopped.
    // An on-demand worker pool has no standing host to resolve.
    probeRunnerAvailable: async () =>
      config.simulations !== undefined &&
      (!runnerHost ||
        (await injected.addresses.addressesOf(runnerHost)).length > 0),
    store: await injected.blobStoreFactory(
      evidenceStoreConfiguration(config.readiness),
    ),
    models,
    providers: injected.providers ?? composeResearchProviders(config),
    // A test that hands in its own models may build no research config:
    // the setting's own default stands for it.
    alternativesProcessor:
      config.brandResearch?.alternativesProcessor ??
      BRAND_VAULT_ALTERNATIVES_PROCESSOR[1],
    wikidata: createWikidataAdapter(),
    addresses: injected.addresses,
    ...(config.brandResearch?.contextDevApiKey
      ? {
          blockedPages: createContextDevScrapeAdapter({
            apiKey: config.brandResearch.contextDevApiKey,
          }),
        }
      : {}),
    ...(injected.integrations?.github
      ? { github: injected.integrations.github }
      : {}),
  };
}

function brandVaultFunctions(
  inngest: Inngest,
  database: DatabaseRuntime,
  brandVault: BrandVaultRuntime | undefined,
  telemetry: Telemetry,
  configured: AuthTenantDependencies | undefined,
  capturePath: CapturePath | undefined,
  wakeRunner: (() => Promise<void>) | undefined,
  discovery: BrandDiscoveryWiring | undefined,
): InngestFunction.Like[] {
  if (!brandVault) return [];
  const now = configured?.now;
  return createBrandVaultFunctions({
    inngest,
    probeRunnerAvailable: brandVault.probeRunnerAvailable,
    wakeRunner,
    capturePath: capturePath ?? 'worker',
    database: database.db,
    store: brandVault.store,
    providers: brandVault.providers,
    alternativesProcessor: brandVault.alternativesProcessor,
    ...(brandVault.github ? { github: brandVault.github } : {}),
    addresses: brandVault.addresses,
    ...(brandVault.blockedPages
      ? { blockedPages: brandVault.blockedPages }
      : {}),
    wikidata: brandVault.wikidata,
    modelsFor: (attribution) =>
      recordedBrandVaultModels(brandVault.models, {
        record: createModelCallRecorder({ database: database.db }),
        attribution,
      }),
    telemetry,
    ...(discovery ? { discovery } : {}),
    ...inngestRunsOf(inngest),
    ...(now ? { now } : {}),
  });
}

/** The adapter that speaks the chat's route: Anthropic's API, or OpenAI's Responses API. */
function askAgentrailModelOf(config: AskAgentrailConfig): AskAgentrailModel {
  switch (config.provider) {
    case 'anthropic':
      return createAskAgentrailModel({
        model: config.model,
        apiKey: config.apiKey,
      });
    case 'openai':
      return createAskAgentrailResponsesModel({
        provider: 'openai',
        model: config.model,
        baseUrl: OPENAI_BASE_URL,
        apiKey: config.apiKey,
      });
    case 'azure':
      return createAskAgentrailResponsesModel({
        provider: 'azure',
        model: config.model,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
      });
  }
}

/** Ask Agentrail's model, and the catalog's handlers the routes fill in. */
interface AskAgentrailRuntime {
  readonly model: AskAgentrailModel;
  readonly handlers: ToolHandlerSlot;
}

function simulationFunctions(
  inngest: Inngest,
  database: DatabaseRuntime,
  simulations: ApiConfig['simulations'],
  runtime: SimulationRuntime | undefined,
  judging: ApiConfig['judging'],
  telemetry: Telemetry,
  now: (() => Date) | undefined,
  recommendationProviders: ModelProvidersConfig | undefined,
  pool: WorkerPool | undefined,
): InngestFunction.Like[] {
  if (!simulations || !runtime) return [];
  const snapshots = runtime.snapshots;
  return [
    ...createRecordingSummaryFunctions(
      inngest,
      createSimulationRunReadService({
        database: database.db,
        store: runtime.store,
        storageProfile: simulations.recordStorageProfile,
        snapshots,
      }),
    ),
    ...simulationRunFunctions(
      inngest,
      database,
      simulations,
      runtime,
      telemetry,
      now,
      pool,
    ),
    // Judging reads each run's stamped vault version; without the snapshot
    // reader (readiness not configured) there is nothing to judge against.
    ...(judging && snapshots
      ? createSimulationJudgingFunctions({
          inngest,
          database: database.db,
          telemetry,
          store: runtime.store,
          storageProfile: simulations.recordStorageProfile,
          snapshots,
          models: createModelRouter(
            judging.providers,
            createModelCallRecorder({ database: database.db }),
          ),
          ...(now ? { now } : {}),
        })
      : []),
    // Recommendations reads the current vault version's surfaces and, for
    // a picked-a-competitor run, its stored record.
    ...(snapshots && runtime.store
      ? createRecommendationsFunctions({
          inngest,
          telemetry,
          models:
            recommendationProviders === undefined
              ? undefined
              : createModelRouter(recommendationProviders),
          database: database.db,
          snapshots,
          records: {
            database: database.db,
            store: runtime.store,
            storageProfile: simulations.recordStorageProfile,
          },
          timeBudgetSeconds: simulations.timeBudgetSeconds,
          ...(now ? { now } : {}),
        })
      : []),
    // Gates launch runs and read their records and judgments, so they run
    // where judging does; a missing record store throws when a gate checks.
    ...(judging && snapshots
      ? createWorkflowGateFunctions({
          inngest,
          wakeRunner: simulations.batch
            ? createRunnerWorkPublisher(inngest, telemetry)
            : undefined,
          database: database.db,
          store: runtime.store,
          storageProfile: simulations.recordStorageProfile,
          snapshots,
          timeBudgetSeconds: simulations.timeBudgetSeconds,
          ...(now ? { now } : {}),
        })
      : []),
  ];
}

function simulationRunFunctions(
  inngest: Inngest,
  database: DatabaseRuntime,
  simulations: NonNullable<ApiConfig['simulations']>,
  runtime: SimulationRuntime,
  telemetry: Telemetry,
  now: (() => Date) | undefined,
  pool: WorkerPool | undefined,
): InngestFunction.Like[] {
  return createSimulationFunctions({
    inngest,
    batch: pool,
    wakeRunner: simulations.batch
      ? createRunnerWorkPublisher(inngest, telemetry)
      : undefined,
    database: database.db,
    telemetry,
    judging: runtime.judging,
    testCredentialKey: simulations.testCredentialKey,
    reportFailure: runtime.reportFailure,
    leaseSeconds: simulations.leaseSeconds,
    maxAttempts: simulations.maxAttempts,
    runTokenSecret: simulations.runTokenSecret,
    gatewayBaseUrl: simulations.gatewayBaseUrl,
    snapshots: runtime.snapshots,
    timeBudgetSeconds: simulations.timeBudgetSeconds,
    quota: runtime.quota,
    ...(now ? { now } : {}),
  });
}

/**
 * Agentrail's own agent traffic, sent to its own journeys after each answer.
 * Answers with what the auth webhook records its steps through, when the
 * recorder sends any.
 */
async function registerJourneyRecorder(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression<RawServerDefault>,
    RawReplyDefaultExpression<RawServerDefault>,
    Logger
  >,
  config: ApiConfig,
  authTenant: AuthTenantDependencies | undefined,
  locateAddress: IpLocationLookup,
  backend?: BackendJourneyRecorder,
  shadow?: ShadowJourneyRecorder,
): Promise<AuthJourneySteps | undefined> {
  const settings = config.journeyRecorder;
  if (shadow !== undefined && settings === undefined)
    throw new ConfigurationError(
      'Journey shadow capture requires the legacy recorder',
    );
  const recording =
    backend !== undefined
      ? { backend }
      : settings !== undefined
        ? {
            ...(shadow === undefined ? {} : { shadow }),
            recorder: createAgentrailJourneyRecorder({
              endpoint: settings.endpoint,
              writeSessionSource: config.writeSessionSource === true,
              secret: settings.secret,
              hashKey: settings.hashKey,
              version: config.gitCommitSha ?? 'local',
              locateAddress,
              onError: (error) => app.reportFailure(error),
            }),
          }
        : undefined;
  if (recording === undefined) return undefined;
  const mcpResource = authTenant?.mcp?.resource;
  const sends = createJourneySends((error) => {
    app.reportFailure(error);
  });
  await app.register(journeyRecorderPlugin, {
    ...recording,
    ...(mcpResource ? { mcpPath: new URL(mcpResource).pathname } : {}),
    appOrigins: config.corsAllowedOrigins,
    ...(settings ? { firstPartySecret: settings.firstPartySecret } : {}),
    excludedHosts: config.feedback ? [config.feedback.host] : [],
    sends,
  });
  const recorder = 'recorder' in recording ? recording.recorder : undefined;
  return recorder === undefined
    ? undefined
    : (step) => {
        sends.send(() => recorder.recordAuth(step));
      };
}

function withBackendJourneyTools(
  authTenant: AuthTenantDependencies | undefined,
  backend: Pick<BackendJourneyRecorder, 'wrapTool'> | undefined,
): AuthTenantDependencies | undefined {
  return authTenant?.mcp !== undefined && backend !== undefined
    ? {
        ...authTenant,
        mcp: { ...authTenant.mcp, wrapJourneyTool: backend.wrapTool },
      }
    : authTenant;
}

export async function buildApp({
  config,
  database: suppliedDatabase,
  researchProviders,
  brandVaultModels,
  onboarding,
  logger = createLogger(config),
  telemetry = createNoopTelemetry(),
  ordinaryRouteDeadlineMs,
  inngestClient = createInngestClient(config, logger, {
    middleware: [
      createJobCorrelation(logger),
      createFailedJobReporter(telemetry),
    ],
  }),
  inngestFunctions,
  extensions = [],
  authTenant,
  externalAuthTenant,
  localAuthMailer,
  backendJourneyRecorder,
  shadowJourneyRecorder,
  locateAddress = createIpLocationLookup(),
  addressResolver = createDnsAddressResolver({
    timeoutMs: ADDRESS_LOOKUP_TIMEOUT_MS,
  }),
  journeySandboxes,
  discoverySandboxes,
  captureSandboxes,
  workerBatchFactory,
  blobStoreFactory = createBlobStore,
  blobStoreFactoryModule,
  integrationVendors,
  sdkSetupGithub,
  personaChat,
  personaChooser,
  personaInbox,
  askAgentrailModel,
  askAgentrailHandlers,
  cloudRawPipeline,
  clickhouseRoutes,
  rawClickHouseClient,
  composeRawQueue,
  rolePlan,
  composeObserverQueue,
  rawQueueSqs,
  rawBucketStore,
}: BuildAppOptions) {
  validateOrdinaryRouteDeadline(config, ordinaryRouteDeadlineMs);
  checkExtensions(extensions);
  const databaseHooksSlot = singleSlot(extensions, 'databaseHooks');
  const database = withDatabaseHooks(suppliedDatabase, databaseHooksSlot);
  if (config.inviteCodeRequired === true && databaseHooksSlot === undefined) {
    throw new ConfigurationError(
      'INVITE_CODE_REQUIRED=true requires the Cloud API entry point',
    );
  }
  const quota = singleSlot(extensions, 'quota') ?? unlimitedExecutionQuota;
  if (config.rawQueue && !composeRawQueue) {
    throw new ConfigurationError(
      'The configured ingest queues require the Cloud API entry point',
    );
  }
  if (config.clickhouse?.enabled && !clickhouseRoutes)
    throw new ConfigurationError(
      'ClickHouse connections require the Cloud API entry point',
    );
  const role = config.role ?? ARGUS_ROLE_DEFAULT;
  const plan = rolePlan ?? rolePlanOf(role);
  // A role that serves none of the routes the recorders record would record
  // nothing with their settings, which then say something untrue.
  if (
    !plan.recordsJourneys &&
    (config.journeyRecorder !== undefined ||
      backendJourneyRecorder !== undefined ||
      shadowJourneyRecorder !== undefined)
  )
    throw new ConfigurationError(
      `The ${role} role records no journeys: leave JOURNEY_RECORDER_* and JOURNEY_SHADOW_* unset for it`,
    );
  const app = Fastify({
    loggerInstance: logger,
    // Shadow drains requests and then its loopback exports in preClose.
    // Its admission hook rejects ordinary traffic throughout that drain.
    return503OnClosing: shadowJourneyRecorder === undefined,
    // request.log binds the request id under the name every other record
    // uses, so one search finds them all.
    logController: new LogController({
      disableRequestLogging: true,
      requestIdLogLabel: 'requestId',
    }),
    // One request id for the whole system: Fastify's own id backs
    // request.requestId, the x-request-id header, and the requestId that
    // request.log binds to every record.
    genReqId: createRequestId,
    // Deployed, the load balancer is the one hop in front of the API, and it
    // appends the address it saw to X-Forwarded-For. Trusting that one hop
    // makes request.ip the client's address. Trusting every hop would take
    // the first entry instead, which the client writes itself, and an
    // address limit keyed on it would stop nothing. Hop 0 is the connection's
    // own address: the load balancer.
    trustProxy: (_address, hop) => hop === 0,
    // A URL Fastify cannot route (a malformed percent-encoding, an overlong
    // path parameter) is refused before any hook runs, and Fastify would
    // answer it with its own body. Sending the error instead answers it
    // through the error handler like every other request.
    frameworkErrors: (error, request, reply) => {
      request.requestId = request.id;
      request.correlation = { requestId: request.id };
      request.server.errorHandler(error, request, reply);
    },
  });

  installCloudFrontViewerAddress(app, config.cloudFrontOriginSecret);
  app.decorateRequest('journeyBackendScope', null);
  if (
    backendJourneyRecorder !== undefined ||
    shadowJourneyRecorder !== undefined
  )
    installJourneyHandlerScope(app);
  await app.register(observabilityPlugin, config);
  await app.register(schemaPlugin);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  const initialAuthTenant =
    authTenant ??
    createConfiguredAuthTenant({
      config,
      inngestClient,
      database,
      externalAuthTenant,
      localAuthMailer,
      reportFailure: (error: Error) => {
        app.reportFailure(error);
      },
    });
  const configuredAuthTenant = withBackendJourneyTools(
    initialAuthTenant,
    backendJourneyRecorder ?? shadowJourneyRecorder,
  );
  // Registered before every route, so its hook sees them all. Absent on a
  // role that records nothing (checked above).
  const recordJourneyStep = await registerJourneyRecorder(
    app,
    config,
    configuredAuthTenant,
    locateAddress,
    backendJourneyRecorder,
    shadowJourneyRecorder,
  );
  await app.register(cors, {
    origin: config.corsAllowedOrigins,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // A browser client can send back only the session id it can read.
    exposedHeaders: ['Mcp-Session-Id'],
    // Core's own sign-in keeps its refresh token in a cookie the web app's
    // origin sends with credentials; the hosted product sends none.
    ...(config.localAuth ? { credentials: true } : {}),
  });
  await app.register(databasePlugin, { database });
  if (config.journeyRecorder?.shadow !== undefined)
    await verifyJourneyShadowSources(
      database.db,
      config.journeyRecorder,
      config.journeyRecorder.shadow,
    );
  if (
    plan.linkingObserver &&
    (config.appEnv === 'dev' || config.appEnv === 'prod')
  )
    await app.register(journeyLinkingObserverPlugin, {
      health: createJourneyLinkingHealth({ database: database.db }),
      telemetry,
      environment: config.appEnv,
    });
  await app.register(openapiPlugin, {
    appEnv: config.appEnv,
    extensions: extensions.flatMap((extension) =>
      extension.openapi ? [extension.openapi] : [],
    ),
  });
  const integrations = composeIntegrations(
    config,
    database,
    inngestClient,
    integrationVendors,
    (error: Error) => {
      app.reportFailure(error);
    },
    repositoryClaimsOf(extensions, database.db),
  );
  const cancelBrandVaultRuns = createBrandVaultRunCanceller(
    inngestClient,
    telemetry,
  );
  const composedAuthTenant = composeAuthTenant(
    configuredAuthTenant,
    database,
    integrations?.publisher,
    (error: Error) => {
      app.reportFailure(error);
    },
    recordJourneyStep,
    cancelBrandVaultRuns,
  );
  // Built once: the record store the run screen and judging both read, and
  // where an ended run is sent to be judged.
  const simulationRuntime: SimulationRuntime | undefined = config.simulations
    ? {
        store: await openSimulationRecordStore(
          config.simulations,
          logger,
          telemetry,
          blobStoreFactory,
        ),
        judging: createJudgingRequestPublisher(inngestClient),
        gettingIn: createGettingInRequestedPublisher(inngestClient),
        snapshots: config.readiness
          ? createSnapshotReader({
              database: database.db,
              store: await blobStoreFactory(
                evidenceStoreConfiguration(config.readiness),
              ),
            })
          : undefined,
        probes: config.readiness
          ? {
              captures: await blobStoreFactory(
                evidenceStoreConfiguration(config.readiness),
              ),
              publisher: createProbeReportedPublisher(inngestClient),
            }
          : undefined,
        requestRecordingSummary: (data) =>
          inngestClient.send({
            id: `recording-summary-${data.executionId}`,
            name: RECORDING_SUMMARY_REQUESTED,
            data,
          }),
        reportFailure: (error: Error) => {
          app.reportFailure(error);
        },
        quota,
      }
    : undefined;
  const dockerImage = config.agentJourneys?.dockerImage;
  const dockerSandboxes =
    config.appEnv === 'self-hosted' && dockerImage
      ? createDockerSandboxes({
          journeyImage: dockerImage,
          ...(config.brandDiscovery
            ? { discoveryImage: config.brandDiscovery.image }
            : {}),
          ...(config.brandCapture?.sandbox
            ? { captureImage: config.brandCapture.sandbox.image }
            : {}),
          reportFailure: (error) => {
            logger.error({ err: error }, 'Docker sandbox cleanup failed');
            reportException(telemetry, error);
          },
        })
      : undefined;
  if (dockerSandboxes) app.addHook('onClose', () => dockerSandboxes.close());
  const journeySandboxProvider = journeySandboxes ?? dockerSandboxes?.journey;
  const discoverySandboxProvider =
    discoverySandboxes ?? dockerSandboxes?.discovery;
  const captureSandboxProvider = captureSandboxes ?? dockerSandboxes?.capture;
  // Built once, where readiness runs and the journeys' settings are set: the
  // routes, the scans' writers and the journey function share it.
  const agentJourneys =
    config.readiness && config.agentJourneys && journeySandboxProvider
      ? createAgentJourneyServices({
          database: database.db,
          store: await blobStoreFactory(
            evidenceStoreConfiguration(config.readiness),
          ),
          sandboxes: journeySandboxProvider,
          recorder: await loadRecorderProgram(),
          publisher: createAgentJourneyPublisher(inngestClient),
          settings: config.agentJourneys,
          timeLimitMs: JOURNEY_SANDBOX_TIME_LIMIT_MS,
        })
      : undefined;
  // Brand discovery's attempts: where its settings are set, recording into
  // the simulations' record store, which judging reads.
  const brandDiscoveryInbox = personaInboxEntry(
    config.simulationPersona,
    personaInbox,
  ).inbox;
  // The access read answers wherever test credentials are kept: before
  // brand discovery runs it reads "still trying".
  const wakeRunner = config.simulations?.batch
    ? createRunnerWorkPublisher(inngestClient, telemetry)
    : undefined;
  const gettingIn: GettingInService | undefined = config.simulations
    ? createGettingInService({
        wakeRunner,
        database: database.db,
        tokenKey: config.simulations.testCredentialKey,
        inbox: brandDiscoveryInbox,
        publisher: createGettingInRequestedPublisher(inngestClient),
      })
    : undefined;
  // Each kind's task builder reads stored logins with the test credential key.
  const brandAttemptKinds = config.simulations
    ? attemptKinds({
        database: database.db,
        tokenKey: config.simulations.testCredentialKey,
        inbox: brandDiscoveryInbox,
        snapshots: simulationRuntime?.snapshots,
        jobWords: (snapshots) => (scope, productKey, capabilityKey, surface) =>
          jobWordsOf(
            { database: database.db, snapshots },
            scope,
            productKey,
            capabilityKey,
            surface,
          ),
      })
    : undefined;
  const brandAttempts: BrandAttemptsRuntime | undefined =
    config.brandDiscovery &&
    config.agentJourneys &&
    config.simulations &&
    brandAttemptKinds &&
    discoverySandboxProvider &&
    simulationRuntime?.store
      ? {
          inbox: brandDiscoveryInbox,
          kinds: brandAttemptKinds,
          tokenKey: config.simulations.testCredentialKey,
          records: simulationRuntime.store,
          attempts: createAttemptService({
            wakeRunner,
            database: database.db,
            store: simulationRuntime.store,
            sandboxes: discoverySandboxProvider,
            kinds: brandAttemptKinds,
            models: createModelRouter(config.brandDiscovery.providers),
            publisher: createAttemptReportedPublisher(inngestClient),
            settings: {
              tokenSecret: config.brandDiscovery.tokenSecret,
              publicUrl: config.agentJourneys.publicUrl,
              marginSeconds: config.brandDiscovery.marginSeconds,
              routes: config.brandDiscovery.routes,
            },
          }),
          marginMs: config.brandDiscovery.marginSeconds * 1000,
        }
      : undefined;
  const brandVault = await composeBrandVault(config, {
    models: brandVaultModels,
    blobStoreFactory,
    providers: researchProviders,
    integrations,
    addresses: addressResolver,
  });
  const onboardingService =
    onboarding ??
    composeOnboarding(database, inngestClient, authTenant, brandVault);
  // Capture requests read in Vercel Sandboxes, where the collector image is
  // set: their documents go to the readiness evidence store, as the worker's.
  const captureSettings = config.brandCapture?.sandbox;
  const brandCaptures: BrandCapturesRuntime = {
    path:
      config.appEnv === 'self-hosted'
        ? captureSettings && captureSandboxProvider
          ? 'sandbox'
          : 'worker'
        : (config.brandCapture?.path ?? 'worker'),
    ...(captureSettings &&
    config.agentJourneys &&
    brandVault &&
    captureSandboxProvider
      ? {
          captures: createCaptureSandboxService({
            database: database.db,
            store: brandVault.store,
            sandboxes: captureSandboxProvider,
            publisher: createCaptureReportedPublisher(inngestClient),
            settings: {
              tokenSecret: captureSettings.tokenSecret,
              publicUrl: config.agentJourneys.publicUrl,
              marginSeconds: captureSettings.marginSeconds,
            },
          }),
        }
      : {}),
  };
  // Workflows are written from job attempts where the job kind is registered.
  const jobKind = brandAttemptKinds?.job;
  const generation: GenerationRuntime | undefined =
    config.setupGeneration && simulationRuntime?.store
      ? {
          ...generationModelsOf(
            config.setupGeneration,
            config.readiness?.models.providers,
          ),
          scenarioModelId: config.setupGeneration.model.id,
          askCheckModelId: config.setupGeneration.askCheckModel.id,
          // Exactly when discovery is registered (brandVaultFunctions), so
          // workflow asks wait for attempts only where attempts.settled will
          // come.
          discoveryRegistered:
            brandAttempts !== undefined && brandVault !== undefined,
          // Where discovery is registered and a job attempt can be read:
          // workflows are written from attempts.
          ...(brandAttempts !== undefined &&
          brandVault !== undefined &&
          config.simulations !== undefined &&
          jobKind !== undefined
            ? {
                fromAttempts: {
                  records: {
                    database: database.db,
                    store: simulationRuntime.store,
                    storageProfile: config.simulations.recordStorageProfile,
                  },
                  jobHosts: (row) => jobKind.productHostsOf(row),
                },
              }
            : {}),
          overlays: simulationRuntime.store,
          onboarding: onboardingService,
        }
      : undefined;
  // Only answer execution needs provider credentials. Saved conversations
  // remain available through the independently registered chat routes.
  const askAgentrail: AskAgentrailRuntime | undefined = config.askAgentrail
    ? {
        model: askAgentrailModel ?? askAgentrailModelOf(config.askAgentrail),
        handlers: askAgentrailHandlers ?? createToolHandlerSlot(),
      }
    : undefined;
  const prChecks = prCheckRuntimeOf(config, addressResolver);
  const sdkSetupGithubAccess = sdkSetupGithubOf(config, sdkSetupGithub);
  // SDK setup's attempts:
  // what they send, and the gateway's usage and refusal reports for one.
  const sdkSetupEvents = createSdkSetupAttemptPublisher(
    inngestClient,
    telemetry,
  );
  const sdkSetupCaps = config.sdkSetupAttempts?.caps ?? SDK_SETUP_CAPS;
  const sdkSetupGatewayCalls = createSdkSetupGatewayCalls({
    database: database.db,
    events: sdkSetupEvents,
    ...(composedAuthTenant?.now ? { now: composedAuthTenant.now } : {}),
  });
  // The Local Runner's reads and writes, which its routes and
  // the `sdk` agent tools share.
  const sdkSetupLocalRuns = createSdkSetupLocalRuns({
    database: database.db,
    setup: config.sdkSetup,
    collectorOrigin: config.publicUrl,
    github: sdkSetupGithubAccess,
    ...(composedAuthTenant?.now ? { now: composedAuthTenant.now } : {}),
  });
  // The PR checks web adapter keeps a connection pool; it drains on close.
  if (prChecks) app.addHook('onClose', () => prChecks.web.close());
  const simulationRoutes: SimulationsRouteOptions | undefined =
    config.simulations && simulationRuntime
      ? {
          settings: {
            ...config.simulations,
            wakeRunner,
            setupAttempts: sdkSetupGatewayCalls,
          },
          runtime: simulationRuntime,
          ...(config.simulationPersona
            ? {
                persona: {
                  deadlineMs: config.simulationPersona.deadlineMs,
                  persona: {
                    model: config.simulationPersona.model,
                    lastTryMs: config.simulationPersona.lastTryMs,
                    isSetupAttempt: (executionId: string) =>
                      sdkSetupGatewayCalls.isAttempt(executionId),
                    chat: personaChatOf(config.simulationPersona, personaChat),
                    chooser: personaChooserOf(
                      config.simulationPersona,
                      personaChooser,
                    ),
                    records: simulationRuntime.store,
                    secrets: {
                      snapshots: simulationRuntime.snapshots,
                      testCredentialKey: config.simulations.testCredentialKey,
                      runTokenSecret: config.simulations.runTokenSecret,
                      gatewayBaseUrl: config.simulations.gatewayBaseUrl,
                    },
                  },
                },
              }
            : {}),
        }
      : undefined;
  const wakeReadiness =
    config.appEnv === 'self-hosted' || config.readiness?.batch
      ? createReadinessWorkPublisher(inngestClient, telemetry)
      : undefined;
  const readinessRoutes: ReadinessModuleOptions | undefined = config.readiness
    ? {
        readiness: config.readiness,
        blobStoreFactory,
        publisher: createReadinessScoringPublisher(inngestClient),
        ...(wakeReadiness ? { wakeReadiness } : {}),
        endedPublisher: createPublicScanEndedPublisher(inngestClient),
        capturePublisher: createCaptureReportedPublisher(inngestClient),
        capturePath: brandCaptures.path,
      }
    : undefined;
  const localReadiness =
    config.appEnv === 'self-hosted' && readinessRoutes && plan.inngest
      ? createLocalReadinessWorker({
          execution: createReadinessExecutionService({
            ...readinessRoutes,
            database: database.db,
          }),
          store: () =>
            blobStoreFactory(
              evidenceStoreConfiguration(readinessRoutes.readiness),
            ),
          reportFailure: (error) => {
            logger.error({ err: error }, 'Local readiness worker failed');
            reportException(telemetry, error);
          },
        })
      : undefined;
  if (localReadiness) {
    app.addHook('onReady', () => localReadiness.start());
    app.addHook('onClose', () => localReadiness.close());
  }
  const brandVaultResearch = brandVault
    ? createResearchRequestedPublisher(inngestClient)
    : undefined;
  const brandDiscoveryPublishers = {
    gettingIn: createGettingInRequestedPublisher(inngestClient),
    attempts: createAttemptsRequestedPublisher(inngestClient),
  };
  const workflowRequests = createWorkflowRequestPublisher(inngestClient);
  const payloadStore = createBlobPayloadStore(
    await blobStoreFactory(payloadStoreConfiguration(config.agentToolPayloads)),
  );
  // Capture publishes a request for the linking job through Inngest.
  const journeyLinkRequests: JourneyLinkingService =
    createJourneyLinkRequestPublisher(inngestClient);
  // Present only where the owner has turned the archive on, so deploying
  // changes nothing before then.
  if (config.rawArchive?.enabled && !cloudRawPipeline)
    throw new ConfigurationError(
      'Raw archiving requires the Cloud API entry point',
    );
  const rawArchiveStore =
    plan.inngest && config.rawArchive?.enabled
      ? await cloudRawPipeline?.archiveStore(config.rawArchive)
      : undefined;
  const rawReaders = {
    linker: plan.inngest
      ? rawClickHouseReader(config.rawClickHouse, 'linker', rawClickHouseClient)
      : undefined,
    maintain:
      plan.inngest &&
      config.rawClickHouse !== undefined &&
      config.rawClickHouse.passwords.maintain !== undefined
        ? requireRawClickHouseClientFactory(rawClickHouseClient)(
            config.rawClickHouse.url,
            'maintain',
            config.rawClickHouse.passwords.maintain,
          )
        : undefined,
    dashboard: rawClickHouseReader(
      config.rawClickHouse,
      'dashboard',
      rawClickHouseClient,
    ),
  };
  // Which queue modes an operator may set, and so where a new workspace
  // starts, whether a person or an agent creates it.
  const rawPipeline: RawPipelineSettings = {
    appEnv: config.appEnv,
    queueConfigured: config.rawQueue !== undefined,
    clickhouseConfigured: config.rawClickHouse !== undefined,
    queueOnlyEnabled: config.rawQueueOnly !== undefined,
  };
  for (const reader of Object.values(rawReaders)) {
    if (reader !== undefined) app.addHook('onClose', () => reader.close());
  }
  const rawQueue = await composeRawQueue?.({
    app: {
      onReady: (hook) => {
        app.addHook('onReady', hook);
      },
      onClose: (hook) => {
        app.addHook('onClose', hook);
      },
      log: app.log,
    },
    config,
    plan,
    sqs: rawQueueSqs,
    rawClickHouseClient,
    bucket: rawBucketStore,
    inngest: inngestClient,
    database,
    reportFailure: (error: Error) => {
      app.reportFailure(error);
    },
  });
  const observerQueue = composeObserverQueue?.({
    app: {
      onReady: (hook) => {
        app.addHook('onReady', hook);
      },
      onClose: (hook) => {
        app.addHook('onClose', hook);
      },
      log: app.log,
    },
    config,
    plan,
    sqs: rawQueueSqs,
    rawClickHouseClient,
    bucket: rawBucketStore,
    inngest: inngestClient,
    database,
    reportFailure: (error: Error) => {
      app.reportFailure(error);
    },
  });
  // An extension's part of capture (the hosted product's capture observer) and
  // the checkpoint Core's own sign-in flows are observed by.
  const observer = captureObserverOf(extensions, {
    config,
    database: database.db,
    inngest: inngestClient,
    rawReader: rawReaders.dashboard,
    addressResolver,
    reportFailure: (error: Error) => {
      app.reportFailure(error);
    },
  });
  const captureObserver = observer.capture;
  // An evaluation of Agentrail's own flow still running finishes before
  // the database closes, or is given up on at the reporter's deadline.
  const accountObserver = observer.dogfood;
  if (accountObserver)
    app.addHook('onClose', async () => {
      await accountObserver.drain();
    });
  const integrationRoutes = integrations
    ? {
        service: integrations.service,
        webhookService: integrations.webhookService,
        publisher: integrations.publisher,
      }
    : undefined;
  if (plan.inngest)
    await registerInngest(app, inngestClient, [
      ...effectiveInngestFunctions(
        inngestFunctions,
        composedAuthTenant,
        inngestClient,
        database,
        config.simulations,
        simulationRuntime,
        config.judging,
        config.readiness,
        role === 'worker' ? 2 : 1,
        agentJourneys,
        config.customerIo,
        config.localAuth?.smtp,
        brandVault,
        generation,
        telemetry,
        integrations?.system,
        config.gitCommitSha,
        config.rawLinkCapacity ?? RAW_LINK_CAPACITY_DEFAULT,
        config.journeyLinking,
        singleSlot(extensions, 'linkingEngine') ?? createJourneyLinkingEngine(),
        askAgentrail,
        prChecks,
        {
          github: sdkSetupGithubAccess,
          setup: config.sdkSetup,
          attempts: config.sdkSetupAttempts,
          events: sdkSetupEvents,
        },
        integrations?.journeyAlertsSlack,
        brandAttempts,
        brandCaptures,
        cloudRawPipeline,
        rawArchiveStore,
        config.rawRetention,
        rawQueue,
        rawReaders,
        rawPipeline,
        extensions.flatMap(
          (extension) =>
            extension.jobs?.({
              config,
              inngest: inngestClient,
              database: database.db,
              telemetry,
              reportFailure: (error: Error) => {
                app.reportFailure(error);
              },
              now: composedAuthTenant?.now,
              addressResolver,
              queueBacklog: rawQueue?.backlog ?? noQueueBacklogProbe,
              simulations:
                config.simulations && simulationRuntime
                  ? {
                      wakeRunner,
                      store: simulationRuntime.store,
                      recordStorageProfile:
                        config.simulations.recordStorageProfile,
                    }
                  : undefined,
              rawReaders: {
                linker: rawReaders.linker,
                dashboard: rawReaders.dashboard,
                maintain: rawReaders.maintain,
              },
              slack: integrations?.journeyAlertsSlack,
              explicitInngestFunctions: inngestFunctions !== undefined,
            }) ?? [],
        ),
        workerBatchFactory,
        blobStoreFactory,
        blobStoreFactoryModule,
        localReadiness ? { batch: localReadiness, capacity: 1 } : undefined,
      ),
    ]);
  const clickhouse = clickhouseRoutes?.({
    config,
    database: database.db,
    reportFailure: (error) => app.reportFailure(error),
    warn: (message) => logger.warn(message),
  });
  await app.register(async (ordinaryRoutes) => {
    await ordinaryRoutes.register(
      ordinaryRouteDeadlinePlugin,
      ordinaryRouteDeadlineMs === undefined
        ? {}
        : { deadlineMs: ordinaryRouteDeadlineMs },
    );
    await ordinaryRoutes.register(rateLimitPlugin);
    await ordinaryRoutes.register(requestTextPlugin);
    const workflowGoalModelFor =
      generation &&
      ((attribution: SpendAttribution) =>
        recordedSetupGenerationModel(generation.draftingModel, {
          record: createModelCallRecorder({ database: database.db }),
          attribution,
        }));
    // Built with the application, not the routes: the worker role answers
    // Ask Agentrail's jobs without serving a route, and the MCP server and
    // the answer job act through the same services. Filled before startup
    // ends, so before Inngest can send the answer job anything.
    const agentToolServices =
      plan.agentTools && composedAuthTenant
        ? await buildAgentToolServices(ordinaryRoutes, composedAuthTenant, {
            simulations: simulationRoutes,
            readiness: readinessRoutes,
            feedback: config.feedback,
            brandVaultResearch,
            brandDiscovery: brandDiscoveryPublishers,
            workflowRequests,
            workflowGoalModelFor,
            payloadStore,
            rawReader: rawReaders.dashboard,
            prChecks: prChecks ? { github: prChecks.github } : undefined,
            inviteCodeRequired: config.inviteCodeRequired === true,
            integrations: integrationRoutes,
            rawPipeline,
            sdkSetup: sdkSetupLocalRuns,
            journeysDiagnosticColumn: config.journeysDiagnosticColumn === true,
          })
        : undefined;
    // The catalog over a set of those services: Core's tools, then each
    // extension's, acting through the same services and database.
    const agentToolRegistryOf = (services: AgentToolServices) =>
      composeAgentToolRegistry(
        services,
        extensions.flatMap(
          (extension) =>
            extension.tools?.({
              ...services,
              database: database.db,
              config,
              now: composedAuthTenant?.now,
            }) ?? [],
        ),
      );
    if (askAgentrail && agentToolServices)
      registerAskAgentrailHandlers(
        askAgentrail.handlers,
        agentToolRegistryOf(agentToolServices),
        agentToolServices,
      );
    switch (plan.routes) {
      case 'capture':
        await ordinaryRoutes.register(captureRoutes, {
          rawIngestTasks: config.rawIngestTasks ?? RAW_INGEST_TASKS_DEFAULT,
          writeSessionSource: config.writeSessionSource === true,
          now: composedAuthTenant?.now,
          journeyLinkRequests,
          locateAddress,
          payloadStore,
          rawEvents: rawQueue?.events,
          observer: captureObserver,
        });
        return;
      case 'health':
        await ordinaryRoutes.register(healthOnlyRoutes);
        return;
      case 'liveness':
        await ordinaryRoutes.register(
          livenessOnlyRoutes,
          rawQueue?.worker
            ? { alive: rawQueue.worker.alive }
            : observerQueue?.worker
              ? { alive: observerQueue.worker.alive }
              : {},
        );
        return;
      case 'ordinary':
        break;
    }
    await ordinaryRoutes.register(routes, {
      rawIngestTasks: config.rawIngestTasks ?? RAW_INGEST_TASKS_DEFAULT,
      writeSessionSource: config.writeSessionSource === true,
      ...(clickhouse ? { clickhouse } : {}),
      ...(composedAuthTenant ? { authTenant: composedAuthTenant } : {}),
      ...(simulationRoutes ? { simulations: simulationRoutes } : {}),
      brandVaultResearch,
      cancelBrandVaultRuns,
      brandDiscovery: brandDiscoveryPublishers,
      workflowRequests,
      ...(workflowGoalModelFor ? { workflowGoalModelFor } : {}),
      ...(readinessRoutes ? { readiness: readinessRoutes } : {}),
      onboarding: onboardingService,
      ...(config.feedback ? { feedback: config.feedback } : {}),
      inviteCodeRequired: config.inviteCodeRequired === true,
      journeysDiagnosticColumn: config.journeysDiagnosticColumn === true,
      notifications: createNotificationService({
        publisher: createNotificationPublisher(inngestClient),
      }),
      journeyLinkRequests,
      locateAddress,
      payloadStore,
      ...(rawQueue ? { rawEvents: rawQueue.events } : {}),
      ...(captureObserver ? { captureObserver } : {}),
      ...(accountObserver ? { accountObserver } : {}),
      rawReader: rawReaders.dashboard,
      rawPipeline,
      ...(cloudRawPipeline
        ? { rawPipelineAdminRoutes: cloudRawPipeline.adminRoutes }
        : {}),
      ...(agentJourneys ? { agentJourneys } : {}),
      ...(brandAttempts ? { brandAttempts: brandAttempts.attempts } : {}),
      quota,
      extensions,
      extensionBase: {
        config,
        inngest: inngestClient,
        telemetry,
        addressResolver,
        queueBacklog: rawQueue?.backlog ?? noQueueBacklogProbe,
        brandAttempts:
          brandAttempts && simulationRuntime?.store
            ? {
                attempts: brandAttempts.attempts,
                kinds: brandAttempts.kinds,
                marginMs: brandAttempts.marginMs,
                store: simulationRuntime.store,
              }
            : undefined,
      },
      ...(gettingIn ? { gettingIn } : {}),
      ...(brandCaptures.captures
        ? { brandCaptures: brandCaptures.captures }
        : {}),
      ...(askAgentrail
        ? {
            askAgentrail: {
              requests: createAskAgentrailPublisher(inngestClient),
              tokens: createRealtimeTokens(inngestClient, {
                devServer: config.inngest?.isDev === true,
                selfHosted: config.appEnv === 'self-hosted',
                ...(config.inngest?.realtimeBaseUrl
                  ? { realtimeBaseUrl: config.inngest.realtimeBaseUrl }
                  : {}),
              }),
              pricedAs: {
                provider: askAgentrail.model.provider,
                model: askAgentrail.model.model,
              },
            },
          }
        : {}),
      ...(agentToolServices ? { agentToolServices, agentToolRegistryOf } : {}),
      ...(integrationRoutes ? { integrations: integrationRoutes } : {}),
      ...(prChecks ? { prChecks: { github: prChecks.github } } : {}),
      sdkSetup: {
        localRuns: sdkSetupLocalRuns,
        service: createSdkSetupService({
          database: database.db,
          setup: config.sdkSetup,
          github: sdkSetupGithubAccess,
          discovery: createSdkSetupDiscoveryPublisher(inngestClient),
          starts: {
            caps: sdkSetupCaps,
            instructionPackVersion: INSTRUCTION_PACK_VERSION,
            events: sdkSetupEvents,
          },
          pullRequests: createSdkSetupPullRequestTracking({
            database: database.db,
            github: sdkSetupGithubAccess?.setup,
            report: ({ error, githubRepositoryId }) => {
              app.log.warn(
                { err: error, githubRepositoryId },
                'SDK setup could not read a pull request from GitHub',
              );
            },
            ...(composedAuthTenant?.now ? { now: composedAuthTenant.now } : {}),
          }),
          ...(composedAuthTenant?.now ? { now: composedAuthTenant.now } : {}),
        }),
        // The setup pool's routes stand where the simulation runners' do,
        // sharing the run-token secret and the gateway, and only with the
        // setup pool's own secret, never the simulation runners'.
        ...(config.simulations &&
        simulationRuntime &&
        config.sdkSetupAttempts?.runnerSecret !== undefined
          ? {
              runner: {
                runnerSecret: config.sdkSetupAttempts.runnerSecret,
                runner: createSdkSetupRunner({
                  database: database.db,
                  setup: config.sdkSetup,
                  github: sdkSetupGithubAccess?.setup,
                  caps: sdkSetupCaps,
                  instructionPackVersion: INSTRUCTION_PACK_VERSION,
                  collectorOrigin: config.publicUrl,
                  events: sdkSetupEvents,
                  runTokenSecret: config.simulations.runTokenSecret,
                  gatewayBaseUrl: config.simulations.gatewayBaseUrl,
                  reportFailure: simulationRuntime.reportFailure,
                  ...(composedAuthTenant?.now
                    ? { now: composedAuthTenant.now }
                    : {}),
                }),
              },
            }
          : {}),
      },
    });
  });

  return app;
}

/** The persona's model: a test's own, else Workers AI where its keys are set. */
function personaChatOf(
  persona: NonNullable<ApiConfig['simulationPersona']>,
  injected: PersonaChat | undefined,
): PersonaChat | undefined {
  if (injected) return injected;
  return persona.cloudflare
    ? createWorkersAiPersonaChat({
        ...persona.cloudflare,
        requestTimeoutMs: persona.requestTimeoutMs,
      })
    : undefined;
}

/** The persona's chooser: a test's own, else Claude where its key is set. */
function personaChooserOf(
  persona: NonNullable<ApiConfig['simulationPersona']>,
  injected: PersonaChooser | undefined,
): PersonaChooser | undefined {
  if (injected) return injected;
  return persona.anthropicApiKey
    ? createAnthropicPersonaChooser({
        apiKey: persona.anthropicApiKey,
        requestTimeoutMs: persona.requestTimeoutMs,
      })
    : undefined;
}

/**
 * Brand discovery's inbox for getting in: a test's own, else AgentMail where
 * its key is set.
 */
function personaInboxEntry(
  persona: ApiConfig['simulationPersona'],
  injected: SimulationInbox | undefined,
): { inbox?: SimulationInbox } {
  if (injected) return { inbox: injected };
  return persona?.agentMail
    ? { inbox: createAgentMailClient(persona.agentMail) }
    : {};
}

/**
 * The one extension's part of capture and Core's sign-in checkpoint, where an
 * extension adds them; nothing otherwise.
 */
function captureObserverOf(
  extensions: readonly ApiExtension[],
  context: CaptureObserverContext,
): CaptureObserverComposition {
  const composing = extensions.filter(
    (extension) => extension.captureObserver !== undefined,
  );
  if (composing.length > 1)
    throw new ConfigurationError(
      `The API extensions ${composing.map((extension) => extension.id).join(', ')} each add capture observer; only one may`,
    );
  return composing[0]?.captureObserver?.(context) ?? {};
}

export { ORDINARY_ROUTE_DEADLINE_MS };

/** The longest time budget among the attempt kinds the service runs. */
function longestAttemptBudgetMs(kinds: AttemptKinds): number {
  return Math.max(...Object.values(kinds).map((kind) => kind.timeBudgetMs));
}
