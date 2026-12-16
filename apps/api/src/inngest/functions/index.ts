import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';
import type { WorkerPool } from '../../ports/worker-batch.js';
import type {
  ReadinessConfig,
  CustomerIoConfig,
} from '../../plugins/config.js';
import type { WakeRunner } from '../../modules/simulations/work-events.js';
import type { InngestFunction, Inngest, TimeStr } from 'inngest';
import type { DatabaseRuntime } from '@agentrail/db';
import type {
  GettingInRequestedPublisher,
  SnapshotReader,
  CapturePath,
  CaptureSandboxService,
} from '../../modules/brand-vaults/index.js';

import { createAgentAccountsCleanupFunction } from './auth-tenancy/agent-accounts-cleanup.js';
import { createAgentAccountsCleanupService } from '../../modules/agent-accounts/cleanup-service.js';
import { createAuthEventProjector } from './auth-tenancy/event-projector.js';
import { createAuthEventsReconciliationFunction } from './auth-tenancy/events-reconciliation.js';
import { createInvitationExpiryFunction } from './auth-tenancy/invitation-expiry.js';
import { createAuthSyncOperationRecoveryFunction } from './auth-tenancy/operation-recovery.js';
import type { AuthEventService } from '../../modules/auth-events/service.js';
import { createAuthEventReconciliationService } from '../../modules/auth-events/reconciliation-service.js';
import { createInvitationExpiryService } from '../../modules/invitations/expiry-service.js';
import { createAuthSyncOperationRecoveryService } from '../../modules/auth-sync-operations/recovery-service.js';
import type {
  IdentityDirectory,
  IdentityMirror,
} from '../../ports/external-auth.js';
import type { InvitationNotifier } from '../../ports/invitation-notifier.js';
import type { IssuedAuthEmailReader } from '../../ports/auth-email.js';
import type { EmailSender } from '../../ports/email-sender.js';
import { createAuthEmailService } from '../../modules/auth-emails/service.js';
import { createAuthEmailFunction } from './auth-tenancy/auth-email.js';
import { createSignupNoticeFunction } from './auth-tenancy/signup-notice.js';
import type { SignupNoticeSender } from '../../ports/signup-notice.js';

import { createWorkflowGenerationFunction } from './workflows/generation.js';
import { createWorkflowWritingService } from '../../modules/workflows/writing-service.js';
import { createWorkflowGatesFunction } from './workflows/gates.js';
import { createWorkflowMovingUpFunction } from './workflows/moving-up.js';
import {
  createGateRunService,
  createGateService,
} from '../../modules/workflows/gate-service.js';
import { createMovingUpService } from '../../modules/workflows/moving-up-service.js';
import { createWorkflowGenerationService } from '../../modules/workflows/service.js';
import { createScenarioGenerationService } from '../../modules/scenarios/service.js';
import { createSnapshotReader } from '../../modules/brand-vaults/index.js';
import type { OnboardingService } from '../../modules/onboarding/index.js';
import type { SetupGenerationModels } from '../../ports/setup-generation.js';

export function createAuthTenantFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  externalAuth: IdentityDirectory;
  /**
   * The outside provider's event stream and the service that projects it;
   * absent where the directory is Core's own, which then runs no projector
   * or reconciliation and expires invitations on the same clock alone.
   */
  mirror?: {
    identityMirror: IdentityMirror;
    authEventService: Pick<AuthEventService, 'projectEvent'>;
  };
  telemetry: Telemetry;
  /** Emails an invitation recovery finishes; absent, WorkOS emails it. */
  invitationNotifier?: InvitationNotifier;
  /** Posts each new sign-up; absent, nobody is told of one. */
  signupNotices?: SignupNoticeSender;
  /** Asks for getting in when a recovered setup activates a workspace. */
  gettingIn?: GettingInRequestedPublisher;
  /**
   * Brand discovery's inbox, whose addresses name our own agents' accounts:
   * the daily clean-up of those accounts is registered only with it.
   */
  agentInbox?: Pick<SimulationInbox, 'addressOf'>;
  /**
   * Present where the API emails the codes and links WorkOS issues. Without
   * a Customer.io key the function still exists and fails naming the key.
   */
  authEmails?: {
    issued: IssuedAuthEmailReader;
    emailSender: EmailSender | undefined;
  };
  now?: () => Date;
}): InngestFunction.Like[] {
  const invitationExpiryService = createInvitationExpiryService({
    database: input.database,
  });
  const mirror = input.mirror;
  return [
    ...(input.agentInbox
      ? [
          createAgentAccountsCleanupFunction(
            input.inngest,
            createAgentAccountsCleanupService({
              database: input.database,
              inbox: input.agentInbox,
              ...(input.now ? { now: input.now } : {}),
            }),
            input.telemetry,
          ),
        ]
      : []),
    ...(mirror
      ? [
          createAuthEventProjector(input.inngest, mirror.authEventService),
          createAuthEventsReconciliationFunction(
            input.inngest,
            {
              reconciliationService: createAuthEventReconciliationService({
                database: input.database,
                externalAuth: mirror.identityMirror,
                authEventService: mirror.authEventService,
              }),
              invitationExpiryService,
              ...(input.now ? { now: input.now } : {}),
            },
            input.telemetry,
          ),
        ]
      : [
          createInvitationExpiryFunction(
            input.inngest,
            {
              invitationExpiryService,
              ...(input.now ? { now: input.now } : {}),
            },
            input.telemetry,
          ),
        ]),
    createAuthSyncOperationRecoveryFunction(
      input.inngest,
      createAuthSyncOperationRecoveryService({
        database: input.database,
        externalAuth: input.externalAuth,
        ...(input.invitationNotifier
          ? { invitationNotifier: input.invitationNotifier }
          : {}),
        ...(input.gettingIn ? { gettingIn: input.gettingIn } : {}),
        ...(input.now ? { now: input.now } : {}),
      }),
      input.telemetry,
    ),
    ...(input.signupNotices
      ? [createSignupNoticeFunction(input.inngest, input.signupNotices)]
      : []),
    ...(input.authEmails
      ? [
          createAuthEmailFunction(
            input.inngest,
            input.authEmails.emailSender
              ? createAuthEmailService({
                  issued: input.authEmails.issued,
                  emailSender: input.authEmails.emailSender,
                  ...(input.now ? { now: input.now } : {}),
                })
              : undefined,
          ),
        ]
      : []),
  ];
}

import type { BlobStore } from '@agentrail/blob-storage';

import { findWorkspaceGithubInstallation } from '../../modules/integrations/index.js';
import {
  createResearchService,
  type ResearchService,
} from '../../modules/brand-vaults/research/research-service.js';
import type {
  AlternativesProcessor,
  ResearchProviders,
} from '../../ports/brand-research.js';
import type { BlockedPageReader } from '../../ports/blocked-pages.js';
import type { AddressResolver } from '../../ports/address-resolver.js';
import type { WikidataEntityLookup } from '../../ports/wikidata-entities.js';
import type {
  GithubSourceReader,
  GithubPullRequests,
  GithubSdkSetup,
} from '../../ports/integration-vendor.js';
import { createBrandVaultRefreshFunction } from './brand-vaults/refresh.js';
import { createBrandVaultResearchProviderFunction } from './brand-vaults/research-provider.js';
import type { BrandVaultModels } from '../../ports/brand-vault-model.js';
import type { SpendAttribution } from '../../ports/model-spend.js';
import {
  createBrandVaultResearchFunction,
  reportBlockedPageFailure,
} from './brand-vaults/research.js';
import { createBrandVaultResearchCancelledFunction } from './brand-vaults/research-cancelled.js';
import { createBrandVaultRunFeedbackFunction } from './brand-vaults/run-feedback.js';
import { createBrandRunsGoneSweepFunction } from './brand-vaults/runs-gone-sweep.js';
import type { InngestRuns } from '../../ports/inngest-runs.js';

/**
 * The Brand Vault's functions:
 * research with its provider and extraction children, the end of a cancelled
 * research run, the weekly refresh,
 * the daily change check and run feedback. Registered where readiness runs: the readiness
 * worker captures every document research reads, into readiness's store.
 */
export function createBrandVaultFunctions(input: {
  readonly probeRunnerAvailable?: (() => Promise<boolean>) | undefined;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  inngest: Inngest;
  /** `sandbox`: research asks each capture request of its sandbox by event. */
  capturePath: CapturePath;
  database: DatabaseRuntime['db'];
  store: BlobStore;
  /** Each outside research service whose key is set. */
  providers: ResearchProviders;
  /** The processor the alternatives question runs on. */
  alternativesProcessor: AlternativesProcessor;
  /** Absent when the GitHub App isn't configured. */
  github?: GithubSourceReader;
  /** DNS, where research looks up the company's surface hosts no URL named. */
  addresses: AddressResolver;
  blockedPages?: BlockedPageReader;
  /** Wikidata's items for the company, read through its public API. */
  wikidata: WikidataEntityLookup;
  /**
   * Each Brand Vault question's adapter, picked at startup, recording its
   * spend against `spend`.
   */
  modelsFor: (spend: SpendAttribution) => BrandVaultModels;
  telemetry: Telemetry;
  /**
   * Brand discovery, where the attempt functions are registered with
   * getting in and keys: generation's `discoveryRegistered` says exactly
   * this.
   */
  discovery?: BrandDiscoveryWiring;
  /**
   * Inngest's run status, where the API can ask it (a signing key deployed,
   * the Dev Server locally): the gone-runs sweep is registered with it.
   */
  runs?: InngestRuns;
  now?: () => Date;
}): InngestFunction.Like[] {
  const { inngest, database, telemetry } = input;
  const research = createResearchService({
    database,
    probeRunnerAvailable: input.probeRunnerAvailable,
    probePublisher: createProbeReportedPublisher(inngest),
    wakeRunner: input.wakeRunner,
    store: input.store,
    ...(input.github ? { github: input.github } : {}),
    addresses: input.addresses,
    ...(input.blockedPages
      ? {
          blockedPages: {
            reader: input.blockedPages,
            reportFailure: reportBlockedPageFailure(inngest, telemetry),
          },
        }
      : {}),
    ...(input.providers.pageCopies
      ? { pageCopies: input.providers.pageCopies }
      : {}),
    wikidata: input.wikidata,
    findGithubInstallation: (scope) =>
      findWorkspaceGithubInstallation(database, scope),
    // The daily change check captures the pages Open recommendations' edits
    // change.
    followedPages: (scope) => readEditedAddresses(database, scope),
    ...(input.now ? { now: input.now } : {}),
  });
  const providerFunction = createBrandVaultResearchProviderFunction(inngest, {
    ...(input.providers.alternatives
      ? { alternatives: input.providers.alternatives }
      : {}),
    telemetry,
  });
  const researchFunction = createBrandVaultResearchFunction(inngest, {
    research,
    providerFunction,
    modelsFor: input.modelsFor,
    ...(input.providers.wordings ? { wordings: input.providers.wordings } : {}),
    alternativesProcessor: input.alternativesProcessor,
    telemetry,
    capturePath: input.capturePath,
  });
  const discoveryFunctions = input.discovery
    ? brandDiscoveryFunctions(inngest, {
        wiring: input.discovery,
        research,
        database,
        vaultStore: input.store,
        modelsFor: input.modelsFor,
        telemetry,
        ...(input.now ? { now: input.now } : {}),
      })
    : [];
  return [
    researchFunction,
    createBrandVaultResearchCancelledFunction(inngest, {
      research,
      researchFunction,
    }),
    ...discoveryFunctions,
    providerFunction,
    createBrandVaultRefreshFunction(inngest, research, telemetry),
    // The daily change check (brand-vaults/change-check.ts) is kept but not
    // served: daily scans are off for now (decided 2026-11-04).
    createBrandVaultRunFeedbackFunction(inngest),
    ...(input.runs
      ? [
          createBrandRunsGoneSweepFunction(inngest, {
            runs: input.runs,
            research,
            ...(input.discovery ? { attempts: input.discovery.attempts } : {}),
            telemetry,
            ...(input.now ? { now: input.now } : {}),
          }),
        ]
      : []),
  ];
}

import { createSimulationLeaseSweepFunction } from './simulations/lease-sweep.js';
import { createSignInCleanupFunction } from './connected-app-auth/cleanup.js';
import { createSignInCleanupService } from '../../modules/connected-app-auth/index.js';
import { createConnectorInspectionRunnerService } from '../../modules/connector-inspections/index.js';
import { createSimulationPromptScheduleFunction } from './simulations/prompt-schedule.js';
import { createSimulationRepositoryCheckFunction } from './simulations/repository-check.js';
import { createSimulationRunnerWorkFunction } from './simulations/runner-work.js';
import {
  createSimulationExecutionService,
  type JudgingRequests,
} from '../../modules/simulations/execution-service.js';
import { createSimulationPreparationService } from '../../modules/simulations/preparation-service.js';
import { createProbeReportedPublisher } from '../publishers/brand-vault-publisher.js';
import { createSimulationProbeService } from '../../modules/simulations/probe-service.js';
import { createSimulationPromptScheduleService } from '../../modules/simulations/prompt-schedule-service.js';
import { createRunnerWorkService } from '../../modules/simulations/runner-work-service.js';
import type { SimulationInbox } from '../../ports/simulation-inbox.js';
import {
  reportException,
  type Telemetry,
} from '../../observability/reporter.js';

/**
 * Generation: drafts
 * workflows and scenarios from each published vault version. Registered where
 * the Brand Vault runs and the generation model's key is set; overlay files go
 * to the simulation record store.
 */
export function createWorkflowFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  /** The Brand Vault's store, where its versions' snapshots are. */
  vaultStore: BlobStore;
  /** The record bucket, where overlay files go. */
  overlays: BlobStore;
  /**
   * Generation's adapters, picked at startup, recording their spend against
   * `spend`.
   */
  modelsFor: (spend: SpendAttribution) => SetupGenerationModels;
  /** `SETUP_GENERATION_MODEL`. */
  scenarioModelId: string;
  askCheckModelId: string;
  /** Brand discovery's settings are set: workflow asks wait for its attempts. */
  discoveryRegistered: boolean;
  /**
   * Where discovery is registered: the attempt record store and the job
   * kind's product hosts, so workflows are written from attempts.
   */
  fromAttempts?: {
    readonly records: RecordStorage;
    readonly jobHosts: Parameters<
      typeof createWorkflowWritingService
    >[0]['jobHosts'];
  };
  telemetry: Telemetry;
  onboarding: Pick<OnboardingService, 'recordStageFailure'>;
  now?: () => Date;
}): InngestFunction.Like[] {
  const snapshots = createSnapshotReader({
    database: input.database,
    store: input.vaultStore,
  });
  return [
    createWorkflowGenerationFunction(input.inngest, {
      workflows: createWorkflowGenerationService({
        database: input.database,
        snapshots,
        overlays: input.overlays,
        ...(input.now ? { now: input.now } : {}),
      }),
      scenarios: createScenarioGenerationService({
        database: input.database,
        snapshots,
        ...(input.now ? { now: input.now } : {}),
      }),
      onboarding: input.onboarding,
      modelsFor: input.modelsFor,
      scenarioModelId: input.scenarioModelId,
      askCheckModelId: input.askCheckModelId,
      discoveryRegistered: input.discoveryRegistered,
      ...(input.fromAttempts === undefined
        ? {}
        : {
            writing: createWorkflowWritingService({
              database: input.database,
              snapshots,
              records: input.fromAttempts.records,
              jobHosts: input.fromAttempts.jobHosts,
              ...(input.now ? { now: input.now } : {}),
            }),
          }),
      reportFailure: (error) => {
        reportException(input.telemetry, error);
      },
    }),
  ];
}

export function createSimulationFunctions(input: {
  batch?: WorkerPool | undefined;
  wakeRunner?: WakeRunner | undefined;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  judging: JudgingRequests;
  /** The sweep claims nothing, so it builds no assignment and reads no snapshot. */
  testCredentialKey: Buffer;
  reportFailure: (error: Error) => void;
  leaseSeconds: number;
  maxAttempts: number;
  /**
   * The sweep never mints a token -- it only closes attempts nobody is
   * renewing -- but it drives the same service, which does. Passed through
   * rather than made optional: a service with two shapes is a service whose
   * claim path can be built without the thing it cannot work without.
   */
  runTokenSecret: string;
  gatewayBaseUrl: string;
  /**
   * Where the schedule reads each workspace's current vault version; the
   * schedule is not registered without it, as judging is not.
   */
  snapshots: SnapshotReader | undefined;
  /** What each run the schedule launches may spend. */
  timeBudgetSeconds: number;
  /** How many runs each organization may still start (`ExecutionQuotaPort`). */
  quota: ExecutionQuotaPort;
  now?: () => Date;
}): InngestFunction.Like[] {
  const work = createRunnerWorkService({
    database: input.database,
    ...(input.now ? { now: input.now } : {}),
  });
  return [
    ...(input.snapshots
      ? [
          createSimulationPromptScheduleFunction(
            input.inngest,
            createSimulationPromptScheduleService({
              wakeRunner: input.wakeRunner,
              database: input.database,
              snapshots: input.snapshots,
              timeBudgetSeconds: input.timeBudgetSeconds,
              quota: input.quota,
              reportFailure: input.reportFailure,
              ...(input.now ? { now: input.now } : {}),
            }),
            input.telemetry,
          ),
        ]
      : []),
    createSimulationLeaseSweepFunction(
      input.inngest,
      {
        work: input.batch ? work : undefined,
        wakeRunner: input.wakeRunner,
        executions: createSimulationExecutionService({
          database: input.database,
          leaseSeconds: input.leaseSeconds,
          maxAttempts: input.maxAttempts,
          runTokenSecret: input.runTokenSecret,
          gatewayBaseUrl: input.gatewayBaseUrl,
          judging: input.judging,
          snapshots: undefined,
          testCredentialKey: input.testCredentialKey,
          reportFailure: input.reportFailure,
          ...(input.now ? { now: input.now } : {}),
        }),
        preparations: createSimulationPreparationService({
          database: input.database,
          leaseSeconds: input.leaseSeconds,
          ...(input.now ? { now: input.now } : {}),
        }),
        // The sweep publishes the same wake-up as a runner report.
        probes: createSimulationProbeService({
          database: input.database,
          reporting: undefined,
          expiryPublisher: createProbeReportedPublisher(input.inngest),
          leaseSeconds: input.leaseSeconds,
          ...(input.now ? { now: input.now } : {}),
        }),
        // The sweep only ends inspections: it builds no assignment and asks
        // no persona.
        inspections: createConnectorInspectionRunnerService({
          database: input.database,
          leaseSeconds: input.leaseSeconds,
          tokenKey: input.testCredentialKey,
          clientMetadataUrl: null,
          answerPage: undefined,
          reportFailure: input.reportFailure,
          ...(input.now ? { now: input.now } : {}),
        }),
      },
      input.telemetry,
    ),
    createSimulationRepositoryCheckFunction(
      input.inngest,
      createSimulationPreparationService({
        database: input.database,
        leaseSeconds: input.leaseSeconds,
        ...(input.now ? { now: input.now } : {}),
      }),
      input.telemetry,
      input.wakeRunner,
    ),
    ...(input.batch
      ? [
          createSimulationRunnerWorkFunction(
            input.inngest,
            work,
            input.batch.batch,
            input.batch.capacity,
          ),
        ]
      : []),
  ];
}

import { createJudgingHistoryService } from '../../modules/simulation-judging/history-service.js';
import { createSimulationJudgingService } from '../../modules/simulation-judging/judging-service.js';
import type { ModelRouter } from '../../adapters/models/router.js';
import { createSimulationJudgingAutoBackfillFunction } from './simulation-judging/auto-backfill.js';
import { createSimulationJudgingBackfillFunction } from './simulation-judging/backfill.js';
import { createSimulationJudgingBackstopFunction } from './simulation-judging/backstop.js';
import { createSimulationJudgingFunction } from './simulation-judging/judging.js';

/**
 * Judging every ended run, judging history again, and the daily backstop.
 * Each question is asked of its prompt file's model through the model router;
 * a provider whose key is not set stops judging, naming the key.
 */
export function createSimulationJudgingFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  store: BlobStore | undefined;
  storageProfile: string;
  snapshots: SnapshotReader;
  models: ModelRouter;
  now?: () => Date;
}): InngestFunction.Like[] {
  const history = createJudgingHistoryService({ database: input.database });
  const service = createSimulationJudgingService({
    database: input.database,
    store: input.store,
    storageProfile: input.storageProfile,
    snapshots: input.snapshots,
    models: input.models,
    ...(input.now ? { now: input.now } : {}),
  });
  return [
    createSimulationJudgingFunction(input.inngest, service, input.telemetry),
    createSimulationJudgingBackfillFunction(
      input.inngest,
      history,
      undefined,
      service.phaseBackfill,
    ),
    createSimulationJudgingAutoBackfillFunction(
      input.inngest,
      history,
      input.telemetry,
    ),
    createSimulationJudgingBackstopFunction(
      input.inngest,
      history,
      input.telemetry,
    ),
  ];
}

import { createReadinessDueScansFunction } from './agent-readiness/due-scans.js';
import { createReadinessModelServices } from './agent-readiness/model-services.js';
import { createReadinessScoringFunctions } from './agent-readiness/scoring.js';
import { createReadinessWorkFunction } from './agent-readiness/readiness-work.js';
import {
  createReadinessShownResultsFunction,
  SHOWN_RESULT_READ_DEADLINE_MS,
} from './agent-readiness/shown-results.js';
import { createPublicScanEndedPublisher } from '../publishers/agent-readiness-publisher.js';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStoreFactory } from '../../ports/blob-store-factory.js';

import { createWorkersAiDecider } from '../../adapters/cloudflare/workers-ai-adapter.js';
import { createAgentidDirectoryLookup } from '../../adapters/readiness-lookups/agentid-directory.js';
import { createParallelSearch } from '../../adapters/readiness-lookups/parallel-search.js';
import { createRegistryLookups } from '../../adapters/readiness-lookups/registries.js';
import { createWikimediaLookups } from '../../adapters/readiness-lookups/wikimedia.js';
import {
  createReadinessCheckAnswersService,
  createReadinessScheduleService,
  createReadinessScoringService,
  createReadinessSiteFactsService,
  createShownResultFill,
  evidenceStoreConfiguration,
  shownResultsOnThreads,
  type LookupSourceSettings,
} from '../../modules/agent-readiness/index.js';
import { createReadinessWorkService } from '../../modules/agent-readiness/readiness-work-service.js';

/**
 * Scoring finished scans, the hourly job that ends silent scans and starts due
 * ones, and the per-minute count of work the readiness worker machines scale on.
 */
export function createAgentReadinessFunctions(input: {
  /** On `sandbox`, capture requests hold no readiness worker slot. */
  capturePath: CapturePath;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  readiness: ReadinessConfig;
  scoringEngineCapacity?: 1 | 2;
  blobStoreFactory?: BlobStoreFactory;
  blobStoreFactoryModule?: string;
  pool?: WorkerPool | undefined;
  telemetry: Telemetry;
  /** Present where agent journeys run: the hourly job starts and sweeps them. */
  journeys?: ScanJourneys;
  now?: () => Date;
}): InngestFunction.Like[] {
  const clock = input.now ? { now: input.now } : {};
  const endedPublisher = createPublicScanEndedPublisher(input.inngest);
  const { siteFacts, checkQuestions, lookups, models } = input.readiness;
  const { requestTimeoutMs } = lookups;
  const search = lookups.parallelApiKey
    ? createParallelSearch({ apiKey: lookups.parallelApiKey, requestTimeoutMs })
    : null;
  const store = (input.blobStoreFactory ?? createBlobStore)(
    evidenceStoreConfiguration(input.readiness),
  );
  const registries = createRegistryLookups({ requestTimeoutMs });
  const decider = siteFacts.cloudflare
    ? createWorkersAiDecider({
        ...siteFacts.cloudflare,
        requestTimeoutMs: siteFacts.requestTimeoutMs,
      })
    : undefined;
  const sources: LookupSourceSettings = {
    'brand-search': search?.['brand-search'] ?? { notSet: 'PARALLEL_API_KEY' },
    'developer-search': search?.['developer-search'] ?? {
      notSet: 'PARALLEL_API_KEY',
    },
    'tools-search': search?.['tools-search'] ?? { notSet: 'PARALLEL_API_KEY' },
    ...createWikimediaLookups({ requestTimeoutMs }),
    ...registries,
    'npm-bin': registries.npmPackage,
    'agentid-directory': createAgentidDirectoryLookup({ requestTimeoutMs }),
  };
  const asking = createReadinessModelServices({
    database: input.database,
    store,
    sources,
    models,
  });
  const scoring = createReadinessScoringService({
    database: input.database,
    readiness: input.readiness,
    engineCapacity: input.scoringEngineCapacity ?? 1,
    ...(input.blobStoreFactory
      ? { blobStoreFactory: input.blobStoreFactory }
      : {}),
    ...(input.blobStoreFactoryModule
      ? { blobStoreFactoryModule: input.blobStoreFactoryModule }
      : {}),
    endedPublisher,
    ...clock,
  });
  const batch = input.pool;
  const work = createReadinessWorkService({
    database: input.database,
    capturePath: input.capturePath,
    ...clock,
  });
  return [
    ...createReadinessScoringFunctions(
      input.inngest,
      {
        scoring,
        siteFacts: createReadinessSiteFactsService({
          store,
          models: siteFacts.models,
          decider,
        }),
        checkAnswers: createReadinessCheckAnswersService({
          store,
          models: checkQuestions.models,
          decider,
        }),
        ...asking,
      },
      input.telemetry,
    ),
    createReadinessShownResultsFunction(input.inngest, {
      database: input.database,
      fill: createShownResultFill({
        database: input.database,
        read: shownResultsOnThreads(
          evidenceStoreConfiguration(input.readiness),
          SHOWN_RESULT_READ_DEADLINE_MS,
          input.blobStoreFactoryModule,
        ),
      }),
      telemetry: input.telemetry,
    }),
    createReadinessDueScansFunction(
      input.inngest,
      createReadinessScheduleService({
        database: input.database,
        endedPublisher,
        leaderboardRescanIntervalDays:
          input.readiness.leaderboardRescanIntervalDays,
        ...(input.journeys ? { journeys: input.journeys } : {}),
        ...clock,
      }),
      input.telemetry,
      input.journeys,
      batch ? work : undefined,
    ),
    ...(batch
      ? [
          createReadinessWorkFunction(
            input.inngest,
            work,
            batch.batch,
            batch.capacity,
          ),
        ]
      : []),
  ];
}

import { createCustomerIoEmailSender } from '../../adapters/customer-io/customer-io-adapter.js';
import {
  createNotificationEmailFunction,
  type SmtpSend,
} from './notifications/email.js';

/**
 * The email function exists whether or not the key does: an email asked for
 * without one fails naming the key instead of reaching no function.
 */
export function createNotificationFunctions(input: {
  inngest: Inngest;
  customerIo?: CustomerIoConfig;
  smtp?: SmtpSend | undefined;
}) {
  return [
    createNotificationEmailFunction(
      input.inngest,
      input.customerIo
        ? createCustomerIoEmailSender(input.customerIo)
        : undefined,
      input.smtp,
    ),
  ];
}

import { createNotificationPublisher } from '../publishers/notification-publisher.js';
import { createNotificationService } from '../../modules/notifications/service.js';

/** Agentrail's own MCP and CLI sign-in server's daily cleanup. */
export function createSignInFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
}): InngestFunction.Like[] {
  return [
    createSignInCleanupFunction(
      input.inngest,
      { cleanup: createSignInCleanupService({ database: input.database }) },
      input.telemetry,
    ),
  ];
}

import { createSetupEmailService } from '../../modules/onboarding/index.js';
import { createOnboardingSetupEmailFunction } from './onboarding/setup-email.js';

/**
 * Telling a workspace's Admins that onboarding is done. Registered in every
 * environment, so `onboarding/setup.finished` always reaches a function.
 */
export function createOnboardingFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
}): InngestFunction.Like[] {
  return [
    createOnboardingSetupEmailFunction(input.inngest, {
      email: createSetupEmailService({
        database: input.database,
        notifications: createNotificationService({
          publisher: createNotificationPublisher(input.inngest),
        }),
      }),
    }),
  ];
}

import type {
  AgentJourneyServices,
  ScanJourneys,
} from '../../modules/agent-journeys/index.js';
import { createAgentJourneysMonthlyFunction } from './agent-journeys/monthly.js';
import { createAgentJourneyRunFunction } from './agent-journeys/run.js';

/**
 * Running each agent journey, and the monthly job that starts the top 100's:
 * present where journeys are configured.
 */
export function createAgentJourneyFunctions(input: {
  inngest: Inngest;
  journeys: AgentJourneyServices;
  timeLimitMs: number;
  telemetry: Telemetry;
}): InngestFunction.Like[] {
  return [
    createAgentJourneyRunFunction(input.inngest, {
      run: input.journeys.run,
      timeLimitMs: input.timeLimitMs,
      telemetry: input.telemetry,
    }),
    createAgentJourneysMonthlyFunction(
      input.inngest,
      input.journeys.start,
      input.telemetry,
    ),
  ];
}

import type { AttemptService } from '../../modules/brand-vaults/attempts/index.js';
import { createBrandVaultAttemptCancelledFunction } from './brand-vaults/attempt-cancelled.js';
import { createBrandVaultAttemptFunction } from './brand-vaults/attempt.js';
import { createBrandAttemptsOverdueSweepFunction } from './brand-vaults/attempts-overdue-sweep.js';
import { createBrandVaultCaptureCancelledFunction } from './brand-vaults/capture-cancelled.js';
import { createBrandVaultCaptureFunction } from './brand-vaults/capture.js';

/**
 * Capture requests read in Vercel Sandboxes: one function per request, and
 * the handler that stops a cancelled one's sandbox. Present where the
 * collector image for them is set.
 */
export function createBrandCaptureFunctions(input: {
  inngest: Inngest;
  captures: CaptureSandboxService;
  telemetry: Telemetry;
}): InngestFunction.Like[] {
  const captureFunction = createBrandVaultCaptureFunction(input.inngest, {
    captures: input.captures,
    telemetry: input.telemetry,
  });
  return [
    captureFunction,
    createBrandVaultCaptureCancelledFunction(input.inngest, {
      captures: input.captures,
      captureFunction,
    }),
  ];
}

/**
 * Brand discovery's attempts: one function per attempt, invoked by the run
 * that opened its row, and the handler that ends a cancelled one. Present
 * where brand discovery is configured.
 */
interface BrandAttemptFunctionsInput {
  inngest: Inngest;
  attempts: AttemptService;
  marginMs: number;
  telemetry: Telemetry;
  /** Getting in: absent inbox, each run fails by name and opens nothing. */
  gettingIn?: {
    readonly database: DatabaseRuntime['db'];
    readonly inbox: SimulationInbox | undefined;
    /** Decrypts stored keys, for keys' end state. */
    readonly tokenKey: Buffer;
  };
}

/**
 * The attempt functions by name, for discovery to invoke: the attempt
 * function always; getting in and keys where they are configured.
 */
export function brandAttemptFunctionSet(input: BrandAttemptFunctionsInput): {
  readonly attempt: InngestFunction.Any;
  readonly gettingIn: InngestFunction.Any | undefined;
  readonly keys: InngestFunction.Any | undefined;
  readonly all: InngestFunction.Like[];
} {
  const attemptFunction = createBrandVaultAttemptFunction(input.inngest, {
    attempts: input.attempts,
    marginMs: input.marginMs,
    telemetry: input.telemetry,
  });
  const gettingInFunction = input.gettingIn
    ? createBrandVaultGettingInFunction(input.inngest, {
        database: input.gettingIn.database,
        attempts: input.attempts,
        inbox: input.gettingIn.inbox,
        attemptFunction,
        // A held row is overdue after its budget and two margins, and the
        // next open ends it then.
        heldWaitMs: GETTING_IN_TIME_BUDGET_MS + 2 * input.marginMs,
      })
    : undefined;
  const keysFunction = input.gettingIn
    ? createBrandVaultKeysFunction(input.inngest, {
        database: input.gettingIn.database,
        attempts: input.attempts,
        attemptFunction,
        tokenKey: input.gettingIn.tokenKey,
        heldWaitMs: KEYS_TIME_BUDGET_MS + 2 * input.marginMs,
      })
    : undefined;
  return {
    attempt: attemptFunction,
    gettingIn: gettingInFunction,
    keys: keysFunction,
    all: [
      attemptFunction,
      createBrandVaultAttemptCancelledFunction(input.inngest, {
        attempts: input.attempts,
        attemptFunction,
      }),
      createBrandAttemptsOverdueSweepFunction(
        input.inngest,
        input.attempts,
        input.telemetry,
      ),
      ...(gettingInFunction ? [gettingInFunction] : []),
      ...(keysFunction ? [keysFunction] : []),
    ],
  };
}

import {
  KEYS_TIME_BUDGET_MS,
  readHandedLogin,
} from '../../modules/brand-vaults/attempts/keys-task.js';
import { createBrandVaultKeysFunction } from './brand-vaults/keys.js';
import { GETTING_IN_TIME_BUDGET_MS } from '../../modules/brand-vaults/attempts/getting-in-task.js';
import { createBrandVaultGettingInFunction } from './brand-vaults/getting-in.js';
import type { IntegrationSystemService } from '../../modules/integrations/index.js';
import { createIntegrationConnectionEndFunction } from './integrations/connection-end.js';
import { createIntegrationOrganizationDeletedFunction } from './integrations/organization-deleted.js';
import { createIntegrationVendorChangeFunction } from './integrations/vendor-change.js';
import { createIntegrationWorkspaceDeletedFunction } from './integrations/workspace-deleted.js';

/**
 * The vendors' notices and workspace and organization deletion; registered
 * whenever integrations are.
 */
export function createIntegrationFunctions(input: {
  inngest: Inngest;
  system: IntegrationSystemService;
  telemetry: Telemetry;
}): InngestFunction.Like[] {
  return [
    createIntegrationVendorChangeFunction(input.inngest, input.system),
    createIntegrationWorkspaceDeletedFunction(input.inngest, input.system),
    createIntegrationOrganizationDeletedFunction(input.inngest, input.system),
    createIntegrationConnectionEndFunction(
      input.inngest,
      input.system,
      input.telemetry,
    ),
  ];
}

import type { LinkingEngine } from '../../ports/linking-engine.js';
import {
  createJourneyLinkingService,
  createJourneyRelabelService,
  type SettledPruneReader,
} from '../../modules/journey-linking/index.js';
import { createAgentToolCallsReclassifyService } from '../../modules/agent-tool-analytics/index.js';
import { createAgentToolCallsReclassifyFunction } from './agent-tool-analytics/reclassify.js';
import {
  createJourneyLinkingRelabelAllFunction,
  createJourneyLinkingRelabelFunction,
} from './journey-linking/relabel.js';
import {
  createJourneyLinkingFunction,
  createJourneyLinkingContinuationFunction,
} from './journey-linking/link.js';
import { createJourneyLinkingSweepFunction } from './journey-linking/sweep.js';
import { createRawRetentionService } from '../../modules/raw-retention/index.js';
import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import { createRawRetentionSweepFunction } from './raw-retention/sweep.js';
import { createRawRetentionWorkspaceFunction } from './raw-retention/workspace.js';
import type {
  ClickHouseSettledJourneysReader,
  ClickHouseSettledJourneysWriter,
  RawStoreReader,
} from '../../adapters/raw-store/index.js';

/**
 * Linking each workspace's journeys after its events arrive, and the sweep
 * that catches a lost request. Present everywhere the collector is: it needs
 * nothing but the database.
 */
export function createJourneyLinkingFunctions(input: {
  readonly alertsDue?: Pick<JourneyAlertsPassService, 'nextDueAt'>;
  /** What links: Core's journey linker, or an extension's engine. */
  engine: LinkingEngine;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  rawReader?: RawStoreReader | undefined;
  /**
   * Where a committed run flushes its settled journeys, and the queue that
   * holds back what may settle; present wherever the linker reads ClickHouse.
   */
  settledFlush?:
    | {
        readonly writer: ClickHouseSettledJourneysWriter;
        readonly queueBacklog: QueueBacklogProbe;
        readonly pruneReader?: SettledPruneReader;
      }
    | undefined;
  /**
   * Durable background ClickHouse cutover & settled backfill; present wherever
   * the worker holds ClickHouse maintenance credentials.
   */
  clickhouseCutover?:
    | {
        readonly writer: ClickHouseSettledJourneysWriter;
        readonly reader: ClickHouseSettledJourneysReader;
      }
    | undefined;
  /** The commit the API runs (`ApiConfig.gitCommitSha`): absent locally. */
  commitSha: string | undefined;
  /** Workspaces linked at once across the environment (`RAW_LINK_CAPACITY`). */
  capacity: number;
  /** Fixed arrival-collection window (`DEFAULT_LINKING_ARRIVAL_WINDOW` when absent). */
  arrivalWindow?: TimeStr | undefined;
  /** How much of a backlog a run takes (`ApiConfig.journeyLinking`); the service's defaults when absent. */
  runLimits:
    | {
        readonly maxCallsPerRun: number;
        readonly targetEventsPerRun: number;
      }
    | undefined;
  now: (() => Date) | undefined;
}): InngestFunction.Like[] {
  const linking = createJourneyLinkingService({
    database: input.database,
    engine: input.engine,
    rawReader: input.rawReader,
    ...(input.settledFlush === undefined
      ? {}
      : {
          settledFlush: {
            ...input.settledFlush,
            // ClickHouse was unavailable or the queue's backlog unreadable:
            // the watermark stays, so the next flush covers this run's rows.
            onDeferred: ({ runId, err }) => {
              input.inngest.logger.error(
                { linkingRunId: runId, err },
                'settled journeys flush deferred',
              );
            },
            // Anything else the flush met after the run committed. The
            // watermark stays too, but no outage will end by itself: report
            // every one, since throwing would fail a step already committed.
            onFailed: ({ runId, err }) => {
              input.inngest.logger.error(
                { linkingRunId: runId, err },
                'settled journeys flush failed',
              );
              reportException(input.telemetry, err);
            },
            onOutcome: ({ runId, result }) => {
              if (result.kind === 'flushed') {
                input.inngest.logger.info(
                  {
                    linkingRunId: runId,
                    journeysFlushed: result.journeysFlushed,
                    membersFlushed: result.membersFlushed,
                    revisionsFlushed: result.revisionsFlushed,
                    hitPassCap: result.hitPassCap,
                    flushedBefore: result.flushedBefore.toISOString(),
                  },
                  'settled journeys flushed',
                );
              } else if (result.reason === 'awaiting-backfill') {
                input.inngest.logger.warn(
                  { linkingRunId: runId, reason: result.reason },
                  'settled journeys flush skipped',
                );
              } else if (result.reason === 'queue-behind') {
                input.inngest.logger.info(
                  { linkingRunId: runId, reason: result.reason },
                  'settled journeys flush skipped',
                );
              }
            },
          },
        }),
    observeRawInputComparison: (comparison, linkingRunId, failure) => {
      const fields = { linkingRunId, ...comparison };
      if (failure === undefined)
        input.inngest.logger.info(fields, 'raw linking inputs checked');
      else if (failure.level === 'warn')
        input.inngest.logger.warn(
          { ...fields, err: failure.error },
          'raw linking inputs checked',
        );
      else {
        input.inngest.logger.error(
          { ...fields, err: failure.error },
          'raw linking inputs checked',
        );
        reportException(input.telemetry, failure.error);
      }
    },
    reportFailure: (error) => {
      input.inngest.logger.error(
        { err: error },
        'Journey linking skipped a call',
      );
      reportException(input.telemetry, error);
    },
    ...(input.commitSha ? { commitSha: input.commitSha } : {}),
    ...input.runLimits,
    ...(input.now ? { now: input.now } : {}),
  });
  const relabel = createJourneyRelabelService({
    database: input.database,
    engine: input.engine,
    rawReader: input.rawReader,
    ...(input.clickhouseCutover
      ? {
          settled: {
            reader: input.clickhouseCutover.reader,
            writer: input.clickhouseCutover.writer,
          },
        }
      : {}),
  });
  return [
    createJourneyLinkingFunction(
      input.inngest,
      linking,
      input.capacity,
      undefined,
      input.arrivalWindow,
      input.alertsDue,
    ),
    createJourneyLinkingContinuationFunction(
      input.inngest,
      linking,
      input.capacity,
      undefined,
      input.alertsDue,
    ),
    createJourneyLinkingSweepFunction(input.inngest, linking, input.telemetry),
    createJourneyLinkingRelabelFunction(input.inngest, relabel),
    createJourneyLinkingRelabelAllFunction(input.inngest, relabel),
  ];
}

/**
 * Durable background maintenance for agent tool call analytics (reclassifying
 * stale `agent_tool_calls` rows after `CLASSIFIER_VERSION` bumps).
 */
export function createAgentToolAnalyticsFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
}): InngestFunction.Like[] {
  const reclassify = createAgentToolCallsReclassifyService(input.database);
  return [createAgentToolCallsReclassifyFunction(input.inngest, reclassify)];
}

/**
 * The daily retention of the tables linking derives, workspace by workspace.
 * Present only where `RAW_RETENTION_ENABLED` is true; it deletes nothing
 * while `RAW_RETENTION_DRY_RUN` is true.
 */
export function createRawRetentionFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  queue: QueueBacklogProbe;
  /** The raw archive's export runs here: ledger rows it has not passed stay. */
  archived: boolean;
  dryRun: boolean;
  now: (() => Date) | undefined;
}): InngestFunction.Like[] {
  const retention = createRawRetentionService({
    database: input.database,
    queue: input.queue,
    archived: input.archived,
  });
  return [
    createRawRetentionSweepFunction(input.inngest, retention, input.telemetry),
    createRawRetentionWorkspaceFunction(
      input.inngest,
      retention,
      input.dryRun,
      input.now,
    ),
  ];
}

import { createAgentrailDocs } from '../../adapters/agentrail-docs/docs-adapter.js';
import type { AskAgentrailModel } from '../../ports/ask-agentrail-model.js';
import {
  createAnswerService,
  createCatalogAccess,
  type ConversationLive,
  type ToolHandlerSlot,
} from '../../modules/ask-agentrail/index.js';
import {
  createAskAgentrailAnswerFunction,
  reportUnreachableDocs,
} from './ask-agentrail/answer.js';

/**
 * Writing Ask Agentrail's answers: present where the chat's model has its
 * provider's key. The catalog's handlers come from the routes, which build
 * the services they act through (`ToolHandlerSlot`).
 */
export function createAskAgentrailFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  model: AskAgentrailModel;
  live: ConversationLive;
  handlers: ToolHandlerSlot;
  telemetry: Telemetry;
}): InngestFunction.Like[] {
  return [
    createAskAgentrailAnswerFunction(
      input.inngest,
      createAnswerService({
        database: input.database,
        model: input.model,
        live: input.live,
        catalog: createCatalogAccess({
          tools: () => input.handlers.tools(),
          handlers: () => input.handlers.handlers(),
          cardFacts: () => input.handlers.cardFacts(),
          docs: createAgentrailDocs({
            unreachable: reportUnreachableDocs(input.inngest, input.telemetry),
          }),
        }),
      }),
    ),
  ];
}

/**
 * Gates: a gate launches runs and reads their records and
 * judgments, so it is registered where simulations run, records are stored
 * and the vault snapshot reader exists, beside judging.
 */
export function createWorkflowGateFunctions(input: {
  wakeRunner?: WakeRunner | undefined;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  /** Absent when the record store couldn't be opened; a gate's checks then throw. */
  store: BlobStore | undefined;
  storageProfile: string;
  snapshots: SnapshotReader;
  timeBudgetSeconds: number;
  now?: () => Date;
}): InngestFunction.Like[] {
  const gates = createGateService({
    database: input.database,
    ...(input.now ? { now: input.now } : {}),
  });
  return [
    createWorkflowGatesFunction(input.inngest, {
      gates,
      runs: createGateRunService({
        wakeRunner: input.wakeRunner,
        database: input.database,
        snapshots: input.snapshots,
        records: {
          database: input.database,
          store: input.store,
          storageProfile: input.storageProfile,
        },
        timeBudgetSeconds: input.timeBudgetSeconds,
        ...(input.now ? { now: input.now } : {}),
      }),
      timeBudgetSeconds: input.timeBudgetSeconds,
    }),
    createWorkflowMovingUpFunction(
      input.inngest,
      createMovingUpService({ database: input.database }),
    ),
  ];
}

import {
  createRecommendationsService,
  createRecommendationTestService,
  readEditedAddresses,
} from '../../modules/recommendations/index.js';
import type { RecordStorage } from '../../modules/simulation-judging/record-loading.js';
import { createSimulationTestsService } from '../../modules/simulation-tests/index.js';
import { auditWriter } from '../../audit/audit-writer.js';
import { createCapabilityTruthModel } from '../../adapters/models/capability-truth.js';
import { createRecommendationCauseModel } from '../../adapters/models/recommendation-cause.js';
import { CAPABILITY_TRUTH_MODEL_ROUTE } from '../../prompts/recommendations/capability-truth.js';
import { RECOMMENDATION_CAUSE_MODEL_ROUTE } from '../../prompts/recommendations/cause.js';
import { createRecommendationsPassFunction } from './recommendations/pass.js';
import { createRecommendationRecheckEndedFunction } from './recommendations/recheck-ended.js';
import { createSimulationTestResultFunction } from './simulation-tests/result.js';

/**
 * Recommendations' pass after every judged run; the test engine's result
 * after every judged or settled test run; and a Recheck's verdict when it
 * ends.
 */
export function createRecommendationsFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  snapshots: SnapshotReader;
  models: ModelRouter | undefined;
  telemetry: Telemetry;
  records: RecordStorage;
  timeBudgetSeconds: number;
  now?: () => Date;
}): InngestFunction.Like[] {
  const clock = input.now ? { now: input.now } : {};
  const truthClient = input.models?.clientFor(
    CAPABILITY_TRUTH_MODEL_ROUTE,
    null,
  );
  const capabilityTruthModel =
    truthClient === undefined || 'notSet' in truthClient
      ? undefined
      : createCapabilityTruthModel(
          truthClient,
          input.inngest.logger,
          input.telemetry,
        );
  const causeClient = input.models?.clientFor(
    RECOMMENDATION_CAUSE_MODEL_ROUTE,
    null,
  );
  const causeModel =
    causeClient === undefined || 'notSet' in causeClient
      ? undefined
      : createRecommendationCauseModel(
          causeClient,
          input.inngest.logger,
          input.telemetry,
        );
  const tests = createSimulationTestsService({
    database: input.database,
    snapshots: input.snapshots,
    audit: auditWriter,
    timeBudgetSeconds: input.timeBudgetSeconds,
    ...clock,
  });
  return [
    createRecommendationsPassFunction(
      input.inngest,
      createRecommendationsService({
        database: input.database,
        snapshots: input.snapshots,
        records: input.records,
        ...(capabilityTruthModel === undefined ? {} : { capabilityTruthModel }),
        ...(causeModel === undefined ? {} : { causeModel }),
        ...clock,
      }),
    ),
    createSimulationTestResultFunction(input.inngest, tests),
    createRecommendationRecheckEndedFunction(
      input.inngest,
      createRecommendationTestService({
        database: input.database,
        snapshots: input.snapshots,
        records: input.records,
        tests,
        ...clock,
      }),
    ),
  ];
}

import { createPerformanceProjectionService } from '../../modules/plugin-performance/index.js';
import { createPerformanceProjectionFunction } from './plugin-performance/project.js';
import {
  createPerformanceSweepFunction,
  createPerformanceLagFunction,
} from './plugin-performance/sweep.js';
export function createPluginPerformanceFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  now: (() => Date) | undefined;
}): InngestFunction.Like[] {
  const performance = createPerformanceProjectionService({
    database: input.database,
    ...(input.now ? { now: input.now } : {}),
  });
  return [
    createPerformanceProjectionFunction(
      input.inngest,
      performance,
      input.telemetry,
    ),
    createPerformanceSweepFunction(input.inngest, performance, input.telemetry),
    createPerformanceLagFunction(input.inngest, performance, input.telemetry),
  ];
}

import { createConnectorUsageService } from '../../modules/connector-usage/index.js';
import {
  createConnectorUsageRollupFunction,
  createConnectorUsageSweepFunction,
} from './connector-usage/rollup.js';
/** Hourly per-client MCP usage of each plugin, from its deployments' sources. */
export function createConnectorUsageFunctions(input: {
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  rawReader?: RawStoreReader | undefined;
  /** The raw-event queue's backlog: a queue-only workspace counts to it. */
  queue: QueueBacklogProbe;
}): InngestFunction.Like[] {
  const usage = createConnectorUsageService({
    database: input.database,
    rawReader: input.rawReader,
    queue: input.queue,
    onDeadLetteredCall: ({ orgId, workspaceId, sourceId }, callId) => {
      input.inngest.logger.warn(
        { orgId, workspaceId, sourceId, callId },
        'Connector usage skipped a dead-lettered call',
      );
    },
  });
  return [
    createConnectorUsageSweepFunction(input.inngest, usage, input.telemetry),
    createConnectorUsageRollupFunction(input.inngest, usage),
  ];
}

import { createPrCheckService } from '../../modules/pr-checks/index.js';
import type { PrCheckWeb } from '../../ports/pr-check-web.js';
import { createPrCheckCancelFunction } from './pr-checks/cancel.js';
import { createPrCheckLookFunction } from './pr-checks/look.js';
import { createPrCheckOpenFunction } from './pr-checks/open.js';
import {
  createPrCheckReportFunction,
  createPrCheckTestEndedFunction,
} from './pr-checks/report.js';

/**
 * PR checks: opening a
 * check, each look for its builds, its report when the engine's test ends,
 * and cancelling a superseded or closed check's queued runs. All event
 * triggered, with no waits and no timers.
 */
export function createPrCheckFunctions(input: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  snapshots: SnapshotReader;
  records: RecordStorage;
  timeBudgetSeconds: number;
  github: GithubPullRequests;
  web: PrCheckWeb;
  webAppUrl: string;
  now?: () => Date;
}): InngestFunction.Like[] {
  const clock = input.now ? { now: input.now } : {};
  const checks = createPrCheckService({
    wakeRunner: input.wakeRunner,
    database: input.database,
    github: input.github,
    web: input.web,
    snapshots: input.snapshots,
    records: input.records,
    tests: createSimulationTestsService({
      database: input.database,
      snapshots: input.snapshots,
      audit: auditWriter,
      timeBudgetSeconds: input.timeBudgetSeconds,
      ...clock,
    }),
    webAppUrl: input.webAppUrl,
    ...clock,
  });
  return [
    createPrCheckOpenFunction(input.inngest, checks),
    createPrCheckLookFunction(input.inngest, checks),
    createPrCheckTestEndedFunction(input.inngest, checks),
    createPrCheckReportFunction(input.inngest, checks),
    createPrCheckCancelFunction(input.inngest, checks),
  ];
}

import {
  createFirstAlertService,
  type JourneyAlertsPassService,
  createJourneyAlertsSummaryService,
  createReplayExplanationService,
  type ReplayLaunching,
  type SlackAlerts,
} from '../../modules/journey-alerts/index.js';
import { createJourneyAlertsReplayJudgedFunction } from './journey-alerts/replay.js';
import { createJourneyAlertsFirstAlertFunction } from './journey-alerts/first-alert.js';
import {
  createJourneyAlertsDueDispatcherFunction,
  createJourneyAlertsPassFunction,
  createJourneyAlertsPassSweepFunction,
} from './journey-alerts/pass.js';
import {
  createJourneyAlertsAlreadySeenFunction,
  createJourneyAlertsSummaryFunction,
  createJourneyAlertsSummarySweepFunction,
} from './journey-alerts/summary.js';
/**
 * Journey alerts: the due-time pass and its 15-minute sweep, each new stop's first alert (or, for
 * a workspace's first pass, one message listing its stops), and the daily
 * summary. Present everywhere linking is; Slack where the Slack app
 * is configured.
 */
export function createJourneyAlertsFunctions(input: {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  inngest: Inngest;
  database: DatabaseRuntime['db'];
  telemetry: Telemetry;
  rawReader?: RawStoreReader | undefined;
  slack: SlackAlerts | undefined;
  /** Where simulations run: the replays launch with it. */
  replays: ReplayLaunching | undefined;
  pass: JourneyAlertsPassService;
  now?: (() => Date) | undefined;
}): InngestFunction.Like[] {
  const clock = input.now ? { now: input.now } : {};
  const slack = input.slack ? { slack: input.slack } : {};
  const replays = input.replays ? { replays: input.replays } : {};
  const notifications = createNotificationService({
    publisher: createNotificationPublisher(input.inngest),
  });
  const { pass } = input;
  const summaries = createJourneyAlertsSummaryService({
    database: input.database,
    rawReader: input.rawReader,
    notifications,
    ...slack,
    ...clock,
  });
  const alerts = createFirstAlertService({
    wakeRunner: input.wakeRunner,
    database: input.database,
    rawReader: input.rawReader,
    notifications,
    ...slack,
    ...replays,
    ...clock,
  });
  const explanations = createReplayExplanationService({
    database: input.database,
    ...slack,
  });
  return [
    createJourneyAlertsPassSweepFunction(input.inngest, pass, input.telemetry),
    createJourneyAlertsDueDispatcherFunction(input.inngest),
    createJourneyAlertsPassFunction(input.inngest, pass),
    createJourneyAlertsFirstAlertFunction(
      input.inngest,
      alerts,
      input.telemetry,
    ),
    createJourneyAlertsAlreadySeenFunction(
      input.inngest,
      alerts,
      summaries,
      input.telemetry,
    ),
    createJourneyAlertsSummarySweepFunction(
      input.inngest,
      summaries,
      input.telemetry,
      input.now,
    ),
    createJourneyAlertsSummaryFunction(
      input.inngest,
      summaries,
      input.telemetry,
    ),
    createJourneyAlertsReplayJudgedFunction(
      input.inngest,
      explanations,
      input.telemetry,
    ),
  ];
}

/** What discovery needs from the attempt functions and their runtime. */
export interface BrandDiscoveryWiring {
  readonly attempts: AttemptService;
  readonly functions: {
    readonly attempt: InngestFunction.Any;
    readonly gettingIn: InngestFunction.Any;
    readonly keys: InngestFunction.Any;
  };
  /** Decrypts stored logins and keys, only to tell whether one exists. */
  readonly tokenKey: Buffer;
  /** The simulations' record store, where attempt records are. */
  readonly records: BlobStore;
  /** The longest attempt budget and two margins. */
  readonly heldWaitMs: number;
}

function brandDiscoveryFunctions(
  inngest: Inngest,
  input: {
    readonly wiring: BrandDiscoveryWiring;
    readonly research: ResearchService;
    readonly database: DatabaseRuntime['db'];
    readonly vaultStore: BlobStore;
    readonly modelsFor: (spend: SpendAttribution) => BrandVaultModels;
    readonly telemetry: Telemetry;
    readonly now?: () => Date;
  },
): InngestFunction.Like[] {
  const { wiring, database, research } = input;
  const snapshots = createSnapshotReader({ database, store: input.vaultStore });
  const scenarios = createScenarioGenerationService({
    database,
    snapshots,
    ...(input.now ? { now: input.now } : {}),
  });
  const discoveryFunction = createBrandVaultDiscoveryFunction(inngest, {
    research,
    discovery: createDiscoveryService({
      database,
      records: wiring.records,
      snapshots,
      access: createAttemptAccess({
        database,
        tokenKey: wiring.tokenKey,
        snapshots,
      }),
      hasHandedLogin: async (scope, productKey) =>
        (
          await readHandedLogin(database, wiring.tokenKey, scope, productKey, {
            browserState: false,
          })
        )?.handed !== undefined,
      attemptOrder: (scope) => scenarios.attemptOrderFor(scope, []),
      storedUnderstanding: (scope, productKey) =>
        research.storedUnderstanding(scope, productKey),
      ...(input.now ? { now: input.now } : {}),
    }),
    attempts: wiring.attempts,
    attemptFunction: wiring.functions.attempt,
    gettingInFunction: wiring.functions.gettingIn,
    keysFunction: wiring.functions.keys,
    modelsFor: input.modelsFor,
    telemetry: input.telemetry,
    heldWaitMs: wiring.heldWaitMs,
  });
  return [
    discoveryFunction,
    createBrandVaultDiscoveryCancelledFunction(inngest, {
      research,
      discoveryFunction,
    }),
  ];
}

import { createBrandVaultDiscoveryFunction } from './brand-vaults/discovery.js';
import { createBrandVaultDiscoveryCancelledFunction } from './brand-vaults/discovery-cancelled.js';
import {
  createAttemptAccess,
  createDiscoveryService,
} from '../../modules/brand-vaults/attempts/index.js';

/**
 * SDK setup: finding each plan
 * repository's services, where the GitHub App is configured. The Brand
 * Vault's snapshots, where readiness runs, add the hosts it holds.
 */
export function createSdkSetupFunctions(input: {
  readonly inngest: Inngest;
  readonly database: DatabaseRuntime['db'];
  readonly github: GithubSdkSetup;
  readonly snapshots: SnapshotReader | undefined;
  readonly setup: SdkSetupSwitch | undefined;
  readonly caps: SdkSetupCaps;
  readonly events: SdkSetupAttemptEvents;
  /** The setup queue, where the runner stack has published it (`SDK_SETUP_BATCH_*`). */
  readonly pool: WorkerPool | undefined;
  /** The records store the setup pool writes to; absent, nothing is published. */
  readonly store: BlobStore | undefined;
  readonly telemetry: Telemetry;
  readonly now?: () => Date;
}): InngestFunction.Like[] {
  const clock = input.now ? { now: input.now } : {};
  const { inngest, telemetry } = input;
  return [
    createSdkSetupPullRequestWebhookFunction(
      inngest,
      createSdkSetupPullRequestTracking({
        database: input.database,
        github: input.github,
        report: ({ error, githubRepositoryId }) => {
          inngest.logger.warn(
            { err: error, githubRepositoryId },
            'SDK setup could not read a pull request from GitHub',
          );
        },
        ...clock,
      }),
    ),
    ...(input.store === undefined
      ? []
      : [
          createSdkSetupPublishFunction(
            inngest,
            createSdkSetupPublish({
              database: input.database,
              github: input.github,
              store: input.store,
              report: ({ level, error, context }) => {
                if (level === 'warn') {
                  inngest.logger.warn(
                    { err: error, ...context },
                    'SDK setup could not rewrite a pull request description',
                  );
                  return;
                }
                inngest.logger.error(
                  { err: error, ...context },
                  'SDK setup refused or could not publish a change',
                );
                reportException(telemetry, error);
              },
              ...clock,
            }),
          ),
        ]),
    createSdkSetupDiscoverFunction(
      input.inngest,
      createSdkSetupDiscovery({
        database: input.database,
        github: input.github,
        snapshots: input.snapshots,
        setup: input.setup,
        ...clock,
      }),
      input.telemetry,
    ),
    createSdkSetupWakeFunction(
      input.inngest,
      createSdkSetupWorkService({
        database: input.database,
        setup: input.setup,
        caps: input.caps,
      }),
      input.pool,
    ),
    createSdkSetupLeaseSweepFunction(
      input.inngest,
      createSdkSetupSweep({
        database: input.database,
        events: input.events,
        ...clock,
      }),
      input.telemetry,
    ),
  ];
}

import { createSdkSetupDiscoverFunction } from './sdk-setup/discover-repo.js';
import { createSdkSetupLeaseSweepFunction } from './sdk-setup/lease-sweep.js';
import { createSdkSetupPublishFunction } from './sdk-setup/publish-attempt.js';
import { createSdkSetupPullRequestWebhookFunction } from './sdk-setup/pr-webhook.js';
import { createSdkSetupWakeFunction } from './sdk-setup/wake.js';
import {
  createSdkSetupDiscovery,
  createSdkSetupPublish,
  createSdkSetupPullRequestTracking,
  createSdkSetupSweep,
  createSdkSetupWorkService,
  type SdkSetupAttemptEvents,
  type SdkSetupCaps,
  type SdkSetupSwitch,
} from '../../modules/sdk-setup/index.js';
