import { z } from 'zod';

import { canonicalUuidSchema } from './auth-tenancy/common.js';
import { JOURNEY_SOURCE_KINDS } from './journey-ingest.js';
import { simulationGatewayAddressSchema } from './simulations/runs.js';

/**
 * SDK setup across repositories:
 * the closed value sets, one per PostgreSQL enum in
 * agentrail/packages/db/migrations/202611290649_sdk_setup.ts, and the shapes of the JSON
 * its tables store. Parity with the generated unions is proven by
 * agentrail/apps/api/test/contracts-database-enum-parity.test.ts. Route bodies belong to
 * the routes that carry them.
 */

/** Where a repository's discovery is (HLD section 5). */
export const SDK_SETUP_DISCOVERY_STATUSES = [
  'pending',
  'running',
  'discovered',
  'failed',
] as const;
export const sdkSetupDiscoveryStatusSchema = z.enum(
  SDK_SETUP_DISCOVERY_STATUSES,
);
export type SdkSetupDiscoveryStatus = z.infer<
  typeof sdkSetupDiscoveryStatusSchema
>;

/**
 * Why a repository's last discovery failed (HLD section 13):
 * `repository_too_large`, a tree that needs more reads than one walk may
 * make, or more services than one setup covers; `repository_empty`, a
 * default branch with no commit; `could_not_finish`, a run that ended for a
 * cause of Agentrail's own, which Scan again tries again.
 */
export const SDK_SETUP_DISCOVERY_FAILURES = [
  'repository_gone',
  'github_refused',
  'github_unavailable',
  'repository_too_large',
  'repository_empty',
  'could_not_finish',
] as const;
export const sdkSetupDiscoveryFailureSchema = z.enum(
  SDK_SETUP_DISCOVERY_FAILURES,
);
export type SdkSetupDiscoveryFailure = z.infer<
  typeof sdkSetupDiscoveryFailureSchema
>;

/** What a service is. A Next.js app can be a browser, an edge and a server in one folder. */
export const SDK_SETUP_SERVICE_KINDS = [
  'edge',
  'browser',
  'server',
  'cli',
] as const;
export const sdkSetupServiceKindSchema = z.enum(SDK_SETUP_SERVICE_KINDS);
export type SdkSetupServiceKind = z.infer<typeof sdkSetupServiceKindSchema>;

/** Which SDK family fits a service; `javascript` includes TypeScript. */
export const SDK_SETUP_SERVICE_RUNTIMES = [
  'javascript',
  'go',
  'python',
] as const;
export const sdkSetupServiceRuntimeSchema = z.enum(SDK_SETUP_SERVICE_RUNTIMES);
export type SdkSetupServiceRuntime = z.infer<
  typeof sdkSetupServiceRuntimeSchema
>;

/** Agentrail's SDK packages. Never the unrelated PyPI package `agentrail`. */
export const SDK_SETUP_SDK_PACKAGES = [
  'agentrail-edge',
  'agentrail-browser',
  'agentrail-node',
  'agentrail-cli-sdk',
  'agentrail-go',
  'agentrail-python',
] as const;
export const sdkSetupSdkPackageSchema = z.enum(SDK_SETUP_SDK_PACKAGES);
export type SdkSetupSdkPackage = z.infer<typeof sdkSetupSdkPackageSchema>;

/** Where a service's hosts came from, which the page says. */
export const SDK_SETUP_HOSTS_FROM = [
  'github_deployment',
  'brand_vault',
  'admin',
] as const;
export const sdkSetupHostsFromSchema = z.enum(SDK_SETUP_HOSTS_FROM);
export type SdkSetupHostsFrom = z.infer<typeof sdkSetupHostsFromSchema>;

export const SDK_SETUP_ATTEMPT_MODES = ['cloud', 'local'] as const;
export const sdkSetupAttemptModeSchema = z.enum(SDK_SETUP_ATTEMPT_MODES);
export type SdkSetupAttemptMode = z.infer<typeof sdkSetupAttemptModeSchema>;

/**
 * Where an attempt is (HLD section 7). A Cloud attempt goes queued, running,
 * publishing, then `pr_opened`, `pr_updated`, `no_changes` or `failed`; a
 * local one goes queued, then `reported` or `superseded`.
 */
export const SDK_SETUP_ATTEMPT_STATUSES = [
  'queued',
  'running',
  'publishing',
  'pr_opened',
  'pr_updated',
  'no_changes',
  'reported',
  'failed',
  'superseded',
] as const;
export const sdkSetupAttemptStatusSchema = z.enum(SDK_SETUP_ATTEMPT_STATUSES);
export type SdkSetupAttemptStatus = z.infer<typeof sdkSetupAttemptStatusSchema>;

/** Why a Cloud attempt failed (HLD section 13). */
export const SDK_SETUP_ATTEMPT_FAILURES = [
  'could_not_start',
  'clone_failed',
  'agent_ended',
  'interrupted',
  'lease_expired',
  'provider_refused',
  'no_result',
  'refused_change',
  'secret_found',
  'write_access_missing',
  'connection_ended',
  'github_refused',
  'pr_merged',
  'publish_gave_up',
] as const;
export const sdkSetupAttemptFailureSchema = z.enum(SDK_SETUP_ATTEMPT_FAILURES);
export type SdkSetupAttemptFailure = z.infer<
  typeof sdkSetupAttemptFailureSchema
>;

/** A pull request's state, from GitHub's own answers and notices. */
export const SDK_SETUP_PR_STATES = ['open', 'closed', 'merged'] as const;
export const sdkSetupPrStateSchema = z.enum(SDK_SETUP_PR_STATES);
export type SdkSetupPrState = z.infer<typeof sdkSetupPrStateSchema>;

/**
 * The contracts the planner finds between two services (HLD section 6):
 * `trace_header` (a browser site's `traceparent` the server's CORS must
 * allow), `signed_handoff` (an edge and a server sharing the hash key),
 * `session_cookie` (an edge and a browser site sharing the cookie's domain)
 * and `cli_mark` (a command-line tool's receiver needing 0.4.0 or later).
 */
export const SDK_SETUP_CONTRACT_KINDS = [
  'trace_header',
  'signed_handoff',
  'session_cookie',
  'cli_mark',
] as const;
export const sdkSetupContractKindSchema = z.enum(SDK_SETUP_CONTRACT_KINDS);
export type SdkSetupContractKind = z.infer<typeof sdkSetupContractKindSchema>;

/** What a report says of each service. */
export const SDK_SETUP_REPORT_OUTCOMES = [
  'set_up',
  'failed',
  'skipped',
  'not_verified',
] as const;
export const sdkSetupReportOutcomeSchema = z.enum(SDK_SETUP_REPORT_OUTCOMES);
export type SdkSetupReportOutcome = z.infer<typeof sdkSetupReportOutcomeSchema>;

/** The most one stored line, summary or list holds; ported from #514's manifest. */
export const SDK_SETUP_LINE_MAX = 500;
export const SDK_SETUP_SUMMARY_MAX = 2000;
export const SDK_SETUP_LIST_MAX = 32;
/** The most services one repository's snapshot or report names. */
export const SDK_SETUP_SERVICES_MAX = 64;
/** The most repositories, and so the most sibling names, one plan holds. */
export const SDK_SETUP_REPOSITORIES_MAX = 100;

/**
 * PostgreSQL cannot store NUL, and `jsonb` refuses a lone surrogate, which a
 * JSON escape (`\ud800`) can carry through `JSON.parse`; these words end up
 * in jsonb.
 */
const storedText = (schema: z.ZodString) =>
  schema.refine((text) => !text.includes('\0') && text.isWellFormed(), {
    message: 'A NUL character or a lone surrogate cannot be stored',
  });

const line = storedText(z.string().trim().min(1).max(SDK_SETUP_LINE_MAX));

/**
 * A service's folder, relative to the repository's root: `.` for the root, or
 * non-empty segments joined by single `/`, with no backslash and no `.` or
 * `..` segment. The same rule as `sdk_setup_services_app_path_check`.
 */
export const sdkSetupAppPathSchema = z
  .string()
  .max(4096)
  .refine(
    (path) =>
      path === '.' ||
      (/^[^/]+(\/[^/]+)*$/.test(path) &&
        !/(^|\/)\.{1,2}(\/|$)/.test(path) &&
        !path.includes('\\') &&
        !path.includes('\0') &&
        path.isWellFormed()),
    { message: 'A folder is "." or a relative path inside the repository' },
  );

/** A repository-relative file path, such as a manifest's. */
const repositoryFileSchema = storedText(z.string().min(1).max(4096));

/** GitHub's numeric repository id, as text: stable across renames. */
export const sdkSetupGithubRepositoryIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/);

/** `owner/name`, as `sdk_setup_plan_repositories_full_name_check` bounds it. */
const repositoryFullNameSchema = storedText(z.string().min(3).max(255));

const commitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/** A host a service serves or, for a command-line tool, calls: a lowercase DNS name. */
export const sdkSetupHostSchema = z
  .string()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/);

/** A version the instruction pack pins (`0.5.1`). */
const pinnedVersionSchema = z
  .string()
  .regex(/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/);

/** A variable's name: a pull request names variables, never their values. */
const variableNameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

/** A browser source's public key: written into the page, so public by design (D6). */
const browserPublicKeySchema = z.string().regex(/^ajp_[A-Za-z0-9_-]{43}$/);

/** The sources a service can send through: a command-line tool has none. */
const sdkSetupSourceKindSchema = z
  .enum(JOURNEY_SOURCE_KINDS)
  .extract(['edge', 'browser', 'node']);

/**
 * The source a service sends through, linked or not. Only a linked browser
 * source's public key can appear; a source's `ajs_…` secret and the
 * workspace's hash key have no field, and the schema is strict so none can
 * be added by accident.
 */
const sdkSetupSnapshotSourceSchema = z
  .object({
    /** The linked source; null when none is linked, or the one linked was revoked. */
    id: canonicalUuidSchema.nullable(),
    kind: sdkSetupSourceKindSchema,
    /**
     * The variables the code reads, which a person sets: `AGENTRAIL_SECRET`
     * and `AGENTRAIL_HASH_KEY` for an edge or a server, and for a browser site
     * with no linked source its framework's public key variable
     * (`NEXT_PUBLIC_AGENTRAIL_KEY`).
     */
    variables: z.array(variableNameSchema).max(SDK_SETUP_LIST_MAX),
    /** Set only for a linked browser source (D6); otherwise the code reads a variable. */
    publicKey: browserPublicKeySchema.nullable(),
  })
  .strict()
  .refine(
    (source) =>
      source.publicKey === null ||
      (source.kind === 'browser' && source.id !== null),
    {
      message: 'Only a linked browser source has a public key',
      path: ['publicKey'],
    },
  );

/** The source kind each service kind sends through; a command-line tool has none. */
const SOURCE_KIND_FOR_SERVICE = {
  browser: 'browser',
  edge: 'edge',
  server: 'node',
  cli: null,
} as const satisfies Record<
  SdkSetupServiceKind,
  z.infer<typeof sdkSetupSourceKindSchema> | null
>;

/** A service, by what keys it in a plan: its repository, folder and kind. */
const sdkSetupServiceRefSchema = z
  .object({
    repository: repositoryFullNameSchema,
    appPath: sdkSetupAppPathSchema,
    kind: sdkSetupServiceKindSchema,
  })
  .strict();
export type SdkSetupServiceRef = z.infer<typeof sdkSetupServiceRefSchema>;

const sdkSetupSnapshotServiceSchema = z
  .object({
    appPath: sdkSetupAppPathSchema,
    kind: sdkSetupServiceKindSchema,
    framework: storedText(z.string().min(1).max(128)).nullable(),
    manifestPath: repositoryFileSchema,
    /** The SDK it gets, at the pack's pinned version. */
    sdk: sdkSetupSdkPackageSchema,
    sdkVersion: pinnedVersionSchema,
    /** The range it already declares, when it has the SDK. */
    existingSdkRange: storedText(z.string().min(1).max(128)).nullable(),
    serviceName: storedText(z.string().min(1).max(255)),
    /** The hosts it serves; for a command-line tool, the origins it calls. */
    hosts: z.array(sdkSetupHostSchema).max(SDK_SETUP_LIST_MAX),
    /** A browser site's `firstParty`: the hosts its `traceparent` goes to. */
    firstParty: z.array(sdkSetupHostSchema).max(SDK_SETUP_LIST_MAX),
    /** The session cookie's domain an edge and a browser site share. */
    sessionCookieDomain: sdkSetupHostSchema.nullable(),
    /**
     * Null for a command-line tool, which matches
     * `sdk_setup_services_cli_source_check` (a cli row has no
     * `journey_source_id`). Every other kind carries a source object of the
     * kind it sends through, with `id: null` when none is linked; that
     * unlinked row's `journey_source_id` is still null in the table.
     */
    source: sdkSetupSnapshotSourceSchema.nullable(),
  })
  .strict()
  .refine(
    (service) =>
      (service.source?.kind ?? null) === SOURCE_KIND_FOR_SERVICE[service.kind],
    {
      message:
        'A browser sends through a browser source, an edge through an edge source, a server through a node source, and a command-line tool through none',
      path: ['source'],
    },
  );
export type SdkSetupSnapshotService = z.infer<
  typeof sdkSetupSnapshotServiceSchema
>;

const sdkSetupSnapshotContractSchema = z
  .object({
    kind: sdkSetupContractKindSchema,
    services: z.tuple([sdkSetupServiceRefSchema, sdkSetupServiceRefSchema]),
    /** What the pull requests say, with the exact line where one is needed. */
    sentence: storedText(z.string().trim().min(1).max(SDK_SETUP_SUMMARY_MAX)),
  })
  .strict();

/**
 * `sdk_setup_attempts.plan_snapshot`: the frozen, non-secret plan for one
 * repository, built when the attempt starts (HLD section 6). It is the only
 * input the agent's instructions are built from, in Cloud and locally.
 */
export const sdkSetupPlanSnapshotSchema = z
  .object({
    planId: canonicalUuidSchema,
    planRepositoryId: canonicalUuidSchema,
    githubRepositoryId: sdkSetupGithubRepositoryIdSchema,
    fullName: repositoryFullNameSchema,
    defaultBranch: storedText(z.string().min(1).max(255)),
    /** The commit discovery read the services at. */
    discoveredCommit: commitSchema,
    instructionPackVersion: storedText(z.string().min(1).max(64)),
    services: z
      .array(sdkSetupSnapshotServiceSchema)
      .min(1)
      .max(SDK_SETUP_SERVICES_MAX),
    /** The contracts that touch this repository's services. */
    contracts: z
      .array(sdkSetupSnapshotContractSchema)
      .max(SDK_SETUP_SERVICES_MAX * 4),
    /** "Merge and deploy X before Y", or a deploy note inside this repository. */
    mergeOrder: z.array(line).max(SDK_SETUP_REPOSITORIES_MAX),
    /** The plan's other repositories, by full name. */
    siblingRepositories: z
      .array(repositoryFullNameSchema)
      .max(SDK_SETUP_REPOSITORIES_MAX),
  })
  .strict();
export type SdkSetupPlanSnapshot = z.infer<typeof sdkSetupPlanSnapshotSchema>;

/**
 * `sdk_setup_attempts.report`: what was set up, failed, skipped and not
 * verified per service, the checks run, and the variables named, which is
 * what the pull request description says. A Cloud attempt's comes from the
 * agent's `report.json`, a local one's from the developer; both are steerable
 * by the repository's own files, so both are parsed like anything from
 * outside. Keys are not strict: a model that adds a note should not lose its
 * result, so an unknown key is dropped, not refused.
 *
 * Both modes scan the raw report and its decoded keys and string values
 * before schema validation drops unknown keys. A secret ends a Cloud
 * attempt as `secret_found` or refuses a local report (HLD sections 8 and 9).
 */
export const sdkSetupReportSchema = z.object({
  services: z
    .array(
      z.object({
        appPath: sdkSetupAppPathSchema,
        kind: sdkSetupServiceKindSchema,
        outcome: sdkSetupReportOutcomeSchema,
        /** One or two sentences a customer reads. */
        summary: storedText(
          z.string().trim().min(1).max(SDK_SETUP_SUMMARY_MAX),
        ),
      }),
    )
    .max(SDK_SETUP_SERVICES_MAX),
  /** What was run, and what came of it in the agent's words. */
  checks: z
    .array(z.object({ command: line, result: line }))
    .max(SDK_SETUP_LIST_MAX)
    .default([]),
  /** Names only: a value never appears in a pull request. */
  variables: z
    .array(z.object({ name: variableNameSchema, where: line }))
    .max(SDK_SETUP_LIST_MAX)
    .default([]),
  /** What a person must still do or decide, such as where `identify()` belongs. */
  followUps: z.array(line).max(SDK_SETUP_LIST_MAX).default([]),
});
export type SdkSetupReport = z.infer<typeof sdkSetupReportSchema>;

/*
 * The setup page's routes (HLD sections 4.1 to 4.3 and 14), under
 * /v1/workspaces/:workspaceId/sdk-setup. Each answer carries what the page
 * shows and nothing else: no source's secret, no hash key, no token.
 */

/**
 * `GET …/sdk-setup/availability`: whether setup is on for the workspace's
 * organization, the switch and its organization allowlist together. Any
 * member may read it; it is how the web decides whether setup appears.
 */
export const sdkSetupAvailabilitySchema = z.strictObject({
  available: z.boolean(),
});
export type SdkSetupAvailability = z.infer<typeof sdkSetupAvailabilitySchema>;

/** What GitHub lets Agentrail do in the installation, each from its own permission. */
export const sdkSetupCapabilitiesSchema = z.strictObject({
  /** Contents read: finding services, and the Local Runner. */
  readCode: z.boolean(),
  /** Contents write and pull requests write: Cloud pull requests. */
  openPullRequests: z.boolean(),
  /** Deployments read: hosts from GitHub's production deployments. */
  readDeployments: z.boolean(),
});
export type SdkSetupCapabilities = z.infer<typeof sdkSetupCapabilitiesSchema>;

/** `GET …/sdk-setup/github`: the capability probe, read from GitHub now and never stored. */
export const sdkSetupGithubSchema = z.discriminatedUnion('state', [
  /** No live GitHub connection: the page offers Connect GitHub. */
  z.strictObject({ state: z.literal('not_connected') }),
  /** The app was removed from the GitHub account. */
  z.strictObject({ state: z.literal('removed') }),
  z.strictObject({
    state: z.literal('connected'),
    /** Paused in Agentrail, or suspended on GitHub: nothing starts. */
    paused: z.boolean(),
    /** Where an owner of the account approves write access on GitHub. */
    settingsUrl: z.url(),
    capabilities: sdkSetupCapabilitiesSchema,
  }),
]);
export type SdkSetupGithub = z.infer<typeof sdkSetupGithubSchema>;

/** `GET …/sdk-setup/repositories`: every repository the installation can see. */
export const sdkSetupRepositoryChoicesSchema = z.strictObject({
  repositories: z.array(
    z.strictObject({
      githubRepositoryId: sdkSetupGithubRepositoryIdSchema,
      fullName: z.string(),
      private: z.boolean(),
      /** When it was last pushed to; null for a repository with no commits. */
      pushedAt: z.iso.datetime({ offset: true }).nullable(),
      /** Ticked: it is in the plan. */
      inPlan: z.boolean(),
      /**
       * Likely to need the SDK, from the language GitHub names for it: only
       * ever among the 50 most recently pushed, which the page ticks first.
       */
      suggested: z.boolean(),
      /** Why it is suggested ("TypeScript, pushed 3 days ago"); null when it is not. */
      suggestedReason: z.string().nullable(),
    }),
  ),
});
export type SdkSetupRepositoryChoices = z.infer<
  typeof sdkSetupRepositoryChoicesSchema
>;

/** `POST …/sdk-setup/plan/repositories`: tick a repository, by GitHub's id. */
export const sdkSetupAddRepositoryRequestSchema = z.strictObject({
  githubRepositoryId: sdkSetupGithubRepositoryIdSchema,
});

/**
 * `PATCH …/sdk-setup/plans/:planId/services/:serviceId`: the edits review
 * allows (HLD section 4.3). Hosts set by the Admin replace the proposed ones;
 * a source is a live one of the service's kind, or null for none chosen.
 */
export const sdkSetupServiceChangeRequestSchema = z
  .strictObject({
    selected: z.boolean().optional(),
    serviceName: storedText(z.string().trim().min(1).max(255)).optional(),
    hosts: z.array(sdkSetupHostSchema).max(SDK_SETUP_LIST_MAX).optional(),
    journeySourceId: canonicalUuidSchema.nullable().optional(),
  })
  .refine((change) => Object.keys(change).length > 0, {
    message: 'Name at least one change',
  });
export type SdkSetupServiceChangeRequest = z.infer<
  typeof sdkSetupServiceChangeRequestSchema
>;

/** The source a service sends through, as the planner proposes or the Admin chose it. */
export const sdkSetupPlannedSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    /** `linked`: the Admin chose it; `proposed`: the workspace's one live source of the kind. */
    kind: z.enum(['linked', 'proposed']),
    sourceId: canonicalUuidSchema,
    sourceKind: sdkSetupSourceKindSchema,
  }),
  z.strictObject({
    /** `choose`: several live sources of the kind; `create`: none yet. */
    kind: z.enum(['choose', 'create']),
    sourceKind: sdkSetupSourceKindSchema,
  }),
  /** A command-line tool sends through no source. */
  z.strictObject({ kind: z.literal('none') }),
]);

const plannedServiceViewSchema = z.strictObject({
  sdk: sdkSetupSdkPackageSchema,
  /** The version its pull request installs; null for a Go or Python service. */
  sdkVersion: pinnedVersionSchema.nullable(),
  /** The install guide of a Go or Python service, which gets no pull request yet. */
  guideUrl: z.url().nullable(),
  /** The SDK option the service name goes in. */
  nameOption: z.enum(['serviceName', 'service', 'name']),
  /** The hosts it serves; a command-line tool's origins, proposed when the Admin set none. */
  hosts: z.array(sdkSetupHostSchema),
  firstParty: z.array(sdkSetupHostSchema),
  sessionCookieDomain: sdkSetupHostSchema.nullable(),
  source: sdkSetupPlannedSourceSchema,
});

export const sdkSetupServiceViewSchema = z.strictObject({
  id: canonicalUuidSchema,
  appPath: sdkSetupAppPathSchema,
  kind: sdkSetupServiceKindSchema,
  runtime: sdkSetupServiceRuntimeSchema,
  framework: z.string().nullable(),
  /** The file that shows it. */
  manifestPath: z.string(),
  existingSdk: z
    .strictObject({ sdk: sdkSetupSdkPackageSchema, range: z.string() })
    .nullable(),
  selected: z.boolean(),
  serviceName: z.string(),
  hosts: z.array(sdkSetupHostSchema),
  /** Where the hosts came from; null with no hosts. */
  hostsFrom: sdkSetupHostsFromSchema.nullable(),
  /** What it gets; null while it is not selected. */
  planned: plannedServiceViewSchema.nullable(),
});
export type SdkSetupServiceView = z.infer<typeof sdkSetupServiceViewSchema>;

/**
 * A repository's latest attempt, which is its state (HLD section 7): what the
 * page shows beside it, "attempt 2", where it is, and why it failed in the
 * customer's words. Its pull request, once one is tracked.
 */
export const sdkSetupAttemptViewSchema = z.strictObject({
  id: canonicalUuidSchema,
  attemptNumber: z.int().positive(),
  mode: sdkSetupAttemptModeSchema,
  status: sdkSetupAttemptStatusSchema,
  failure: sdkSetupAttemptFailureSchema.nullable(),
  /** The customer's sentence for the failure (HLD section 13); null unless failed. */
  failureSentence: z.string().nullable(),
  pullRequest: z
    .strictObject({
      number: z.int().positive(),
      url: z.url(),
      state: sdkSetupPrStateSchema,
    })
    .nullable(),
});
export type SdkSetupAttemptView = z.infer<typeof sdkSetupAttemptViewSchema>;

export const sdkSetupPlanRepositoryViewSchema = z.strictObject({
  id: canonicalUuidSchema,
  githubRepositoryId: sdkSetupGithubRepositoryIdSchema,
  fullName: z.string(),
  defaultBranch: z.string(),
  discovery: z.strictObject({
    status: sdkSetupDiscoveryStatusSchema,
    failure: sdkSetupDiscoveryFailureSchema.nullable(),
    /** When discovery last moved: "scanned 3 minutes ago". */
    scannedAt: z.iso.datetime({ offset: true }),
  }),
  /** Manifests of languages with no SDK, by path. */
  unsupportedManifests: z.array(z.string()),
  services: z.array(sdkSetupServiceViewSchema),
  /** Null until the repository is first started. */
  latestAttempt: sdkSetupAttemptViewSchema.nullable(),
});
export type SdkSetupPlanRepositoryView = z.infer<
  typeof sdkSetupPlanRepositoryViewSchema
>;

const orderStepSchema = z.strictObject({
  beforeServiceId: canonicalUuidSchema,
  afterServiceId: canonicalUuidSchema,
});

export const sdkSetupPlanViewSchema = z.strictObject({
  id: canonicalUuidSchema,
  repositories: z.array(sdkSetupPlanRepositoryViewSchema),
  /** The workspace's live sources a service can be linked to, for the picker. */
  sources: z.array(
    z.strictObject({
      id: canonicalUuidSchema,
      kind: sdkSetupSourceKindSchema,
      label: z.string(),
    }),
  ),
  contracts: z.array(
    z.strictObject({
      kind: sdkSetupContractKindSchema,
      /** The two services: the browser site, edge or tool first. */
      serviceIds: z.tuple([canonicalUuidSchema, canonicalUuidSchema]),
      sentence: z.string(),
    }),
  ),
  mergeOrder: z.discriminatedUnion('kind', [
    /** Every repository with a selected service, first to merge first. */
    z.strictObject({
      kind: z.literal('ordered'),
      repositories: z.array(z.string()),
    }),
    /** The repositories depend on each other both ways: the steps are the order. */
    z.strictObject({ kind: z.literal('cycle') }),
  ]),
  /** "Merge and deploy X before Y", each between services in two repositories. */
  orderSteps: z.array(orderStepSchema),
  /** The same, between services in one repository: a deploy note in its pull request. */
  deployNotes: z.array(orderStepSchema),
  /** What a person must do that no pull request does. */
  warnings: z.array(z.string()),
  /**
   * How many more Cloud attempts the organization may start today, before
   * 00:00 UTC: the page says so, and a start of more is refused.
   */
  cloudAttemptsLeftToday: z.int().nonnegative(),
});
export type SdkSetupPlanView = z.infer<typeof sdkSetupPlanViewSchema>;

/**
 * `POST …/sdk-setup/attempts`: start the chosen repositories of the
 * workspace's plan, in Cloud (HLD section 4.4) or with the Local Runner
 * (HLD section 4.5). All of them start, or none does, and each starts at
 * most one live attempt. A Cloud start that would pass the day's cap starts
 * nothing (product doc Q9); a local start counts against no cap (product
 * doc Q8) and waits for `agentrail setup apply` to read its plan.
 */
export const sdkSetupStartRequestSchema = z.strictObject({
  planRepositoryIds: z
    .array(canonicalUuidSchema)
    .min(1)
    .max(SDK_SETUP_REPOSITORIES_MAX)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Name each repository once',
    }),
  mode: sdkSetupAttemptModeSchema,
});
export type SdkSetupStartRequest = z.infer<typeof sdkSetupStartRequestSchema>;

/*
 * What a setup-pool runner and the API exchange (HLD section 4.4), under
 * `/internal/sdk-setup/*`, each call stamped as a simulation runner's is. As
 * for a run, nothing here names a tenant: the runner holds an attempt id,
 * and the API maps it to its workspace itself.
 */

const time = z.iso.datetime({ offset: true });
const runnerIdSchema = z.string().min(1).max(255);

/** The most an attempt's instructions may be: well past the pack's longest. */
export const SDK_SETUP_INSTRUCTIONS_MAX = 256 * 1024;

/** A setup-pool runner asks for one attempt: each host has one slot (HLD Q1). */
export const sdkSetupClaimRequestSchema = z.strictObject({
  runnerId: runnerIdSchema,
});

/**
 * One Cloud attempt, handed out under a lease. The runner clones with
 * `clone`, revokes that token, and runs `image` with `environment`, which
 * holds the run token and the gateway's base URL and nothing else that can
 * spend; it never holds a GitHub write token, a source's secret or the hash
 * key (HLD section 8). The agent's instructions are built from `snapshot` by
 * the instruction pack `instructionPackVersion` names.
 */
export const sdkSetupAssignmentSchema = z.strictObject({
  attemptId: canonicalUuidSchema,
  /**
   * Contents read on this one repository, for the clone only: it never
   * reaches the agent's container, and is revoked at `revokeUrl` once the
   * clone ends, however it ended.
   */
  clone: z.strictObject({
    url: z.url(),
    /** The default branch as GitHub names it now; the runner reports the commit it cloned. */
    ref: z.string().min(1).max(255),
    token: z.string().min(1),
    expiresAt: time,
    revokeUrl: z.url(),
  }),
  snapshot: sdkSetupPlanSnapshotSchema,
  instructionPackVersion: storedText(z.string().min(1).max(64)),
  /**
   * The agent's instructions, built from `snapshot` by that pack: the
   * runner hands them to the agent as they are, and the Local Runner is
   * given the same text (HLD section 4.5).
   */
  instructions: z.string().min(1).max(SDK_SETUP_INSTRUCTIONS_MAX),
  /**
   * The only names the setup container may reach over TLS beside the
   * gateway: the registries the pack's package managers download from
   * (HLD section 8, Q12).
   */
  allowedHosts: z.array(sdkSetupHostSchema).min(1).max(SDK_SETUP_LIST_MAX),
  /** A digest, never a tag. */
  image: z.string().min(1).max(512),
  model: z.string().min(1).max(255),
  timeBudgetSeconds: z.int().positive(),
  environment: z.record(z.string().min(1).max(255), z.string()),
  gateway: simulationGatewayAddressSchema,
  /** When the run token dies: the time budget plus the token's margin from the claim. */
  credentialExpiresAt: time,
  /** `setup-records/<attempt>/`: the transcript, commits, files and report, kept 14 days. */
  recordPrefix: z.string().min(1).max(1024),
  leaseExpiresAt: time,
});
export type SdkSetupAssignment = z.infer<typeof sdkSetupAssignmentSchema>;

/** Null when nothing is claimable now: the runner ends, or asks again later. */
export const sdkSetupClaimResponseSchema = z.strictObject({
  assignment: sdkSetupAssignmentSchema.nullable(),
});
export type SdkSetupClaimResponse = z.infer<typeof sdkSetupClaimResponseSchema>;

export const sdkSetupHeartbeatSchema = z.strictObject({
  runnerId: runnerIdSchema,
  attemptId: canonicalUuidSchema,
});
export type SdkSetupHeartbeat = z.infer<typeof sdkSetupHeartbeatSchema>;

/**
 * How a setup container ended, as the runner saw it: `finished` when the
 * agent exited and left its output, and each other value the attempt failure
 * of the same name (HLD section 13). Whether the output is usable is the
 * API's to decide.
 */
export const SDK_SETUP_RUNNER_ENDINGS = [
  'finished',
  'could_not_start',
  'clone_failed',
  'agent_ended',
  'interrupted',
] as const;

/** The most a report's text may be (HLD section 9, #514's bound). */
export const SDK_SETUP_REPORT_MAX_BYTES = 4 * 1024 * 1024;

const commonReportFields = {
  runnerId: runnerIdSchema,
  attemptId: canonicalUuidSchema,
  endedAt: time,
};

/**
 * The runner's report. The commits and files are in `setup-records/`; only
 * the commit cloned and the agent's `report.json` come here. The report is
 * its raw text, null when the agent wrote none: it is scanned for secrets as
 * text before it is parsed, since parsing drops unknown keys, and one over
 * `SDK_SETUP_REPORT_MAX_BYTES` ends the attempt `no_result` rather than being
 * refused here. The route's body limit bounds it.
 */
export const sdkSetupRunnerReportSchema = z.discriminatedUnion('ending', [
  z.strictObject({
    ...commonReportFields,
    ending: z.literal('finished'),
    /** The commit this host cloned: what the pull request's commits are built on. */
    baseCommit: commitSchema,
    report: z.string().nullable(),
  }),
  z.strictObject({
    ...commonReportFields,
    ending: z.enum(SDK_SETUP_RUNNER_ENDINGS).exclude(['finished']),
  }),
]);
export type SdkSetupRunnerReport = z.infer<typeof sdkSetupRunnerReportSchema>;

/**
 * `recorded`, `replayed` when this attempt was reported already (its
 * hand-off is sent again), or `lost` when the runner no longer holds it.
 */
export const sdkSetupRunnerReportResponseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('recorded') }),
  z.strictObject({ kind: z.literal('replayed') }),
  z.strictObject({ kind: z.literal('lost') }),
]);
export type SdkSetupRunnerReportResponse = z.infer<
  typeof sdkSetupRunnerReportResponseSchema
>;

/*
 * What a setup-pool runner leaves under the assignment's `recordPrefix`,
 * `setup-records/<attemptId>/`, for the API's publish to read
 * (HLD sections 4.4 and 9). The runner collects the agent's commits outside
 * the agent's control, once the agent has stopped, as #514's collector did
 * (`images/base/driver/setup-result.ts`, `d67be476d`):
 *
 * - `commits.json`: the commits the agent made on the cloned commit, oldest
 *   first, first parent only, anything left uncommitted as one more commit,
 *   in `sdkSetupCommitsSchema`'s shape; at most
 *   `SDK_SETUP_COMMITS_MAX_BYTES`. None is `[]`, which publishes nothing.
 * - `files/<blob>`: each file a commit writes, its bytes under the git
 *   object id `blob` names, at most `SDK_SETUP_FILE_MAX_BYTES` each. A path
 *   is the agent's to choose, so it never becomes a storage key. A
 *   deletion, a link and a submodule have no file.
 *
 * Every stored file is masked first (`markSecrets`), so the bytes can differ
 * from the id they are stored under; the API never checks one against the
 * other. Storage never replaces an object, so what the publish checks is
 * what it pushes. The report itself comes to the report route as text.
 */

/** The commits' file, under the attempt's record prefix. */
export const SDK_SETUP_COMMITS_FILE = 'commits.json';
/** The folder holding each written file's bytes, by git's object id. */
export const SDK_SETUP_FILES_FOLDER = 'files';
/** Bounds ported from #514 (`d67be476d`): commits, a file, commits, changes. */
export const SDK_SETUP_COMMITS_MAX_BYTES = 16 * 1024 * 1024;
export const SDK_SETUP_FILE_MAX_BYTES = 16 * 1024 * 1024;
export const SDK_SETUP_COMMITS_MAX = 100;
export const SDK_SETUP_CHANGES_PER_COMMIT_MAX = 5000;

/**
 * Where the agent writes its `report.json` inside the setup container
 * (`sdkSetupReportSchema`), which the runner sends to the report route as
 * text. The instructions name it.
 */
export const SDK_SETUP_AGENT_REPORT_PATH = '/output/report.json';

/**
 * One path a commit changed, as `git diff-tree -r --no-renames` gives it:
 * `mode` and `blob` are the new side's, both null for a deletion. A rename
 * is a deletion and an addition.
 */
export const sdkSetupCommitChangeSchema = z
  .object({
    path: storedText(z.string().min(1).max(4096)),
    mode: z
      .string()
      .regex(/^[0-9]{6}$/)
      .nullable(),
    blob: z
      .string()
      .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
      .nullable(),
  })
  .strict()
  .refine((change) => (change.mode === null) === (change.blob === null), {
    message: 'A deletion has neither a mode nor a blob; anything else has both',
  });
export type SdkSetupCommitChange = z.infer<typeof sdkSetupCommitChangeSchema>;

export const sdkSetupCommitSchema = z
  .object({
    message: storedText(z.string().min(1).max(65536)),
    changes: z
      .array(sdkSetupCommitChangeSchema)
      .max(SDK_SETUP_CHANGES_PER_COMMIT_MAX),
  })
  .strict();
export type SdkSetupCommit = z.infer<typeof sdkSetupCommitSchema>;

/** `setup-records/<attemptId>/commits.json`: oldest first. */
export const sdkSetupCommitsSchema = z
  .array(sdkSetupCommitSchema)
  .max(SDK_SETUP_COMMITS_MAX);

/** `GET …/sdk-setup/plan`: the plan of the workspace's live GitHub connection, if it has one. */
export const sdkSetupPlanReadSchema = z.strictObject({
  plan: sdkSetupPlanViewSchema.nullable(),
});
export type SdkSetupPlanRead = z.infer<typeof sdkSetupPlanReadSchema>;

/*
 * The Local Runner's two routes (HLD section 4.5), under
 * /v1/workspaces/:workspaceId/sdk-setup/plans/:planId/repositories/:repositoryId,
 * which the `sdk_get_repo_plan` and `sdk_report_local_run` tools wrap for
 * `agentrail setup apply`.
 */

/**
 * The report path relative to the developer's checkout root.
 */
export const SDK_SETUP_LOCAL_REPORT_PATH = '.agentrail/setup-report.json';

/**
 * `GET …/local-plan`: the repository's queued local attempt, its frozen
 * snapshot, and the instructions rendered from it. The only key the plan
 * carries is a linked browser source's public `ajp_…` key (product doc Q15).
 */
export const sdkSetupLocalPlanSchema = z.strictObject({
  attemptId: canonicalUuidSchema,
  attemptNumber: z.int().positive(),
  snapshot: sdkSetupPlanSnapshotSchema,
  instructionPackVersion: storedText(z.string().min(1).max(64)),
  instructions: z.string().min(1),
  reportPath: z.literal(SDK_SETUP_LOCAL_REPORT_PATH),
});
export type SdkSetupLocalPlan = z.infer<typeof sdkSetupLocalPlanSchema>;

/** The most a local report's text may be: far past what its schema's bounds let it hold. */
export const SDK_SETUP_LOCAL_REPORT_MAX_CHARS = 256 * 1024;

/** The most a pull request's link may be. */
const PULL_REQUEST_URL_MAX = 2048;

/**
 * `POST …/attempts/:attemptId/local-report`: what the developer's run set up,
 * as the text of a report `sdkSetupReportSchema` parses, and the pull
 * request they opened, if any. The report is text, as the runner's is, so
 * the route scans all of it for a secret before parsing drops a key it does
 * not know (HLD section 8).
 */
export const sdkSetupLocalReportRequestSchema = z.strictObject({
  report: z.string().min(1).max(SDK_SETUP_LOCAL_REPORT_MAX_CHARS),
  pullRequestUrl: z
    .url({ protocol: /^https$/ })
    .max(PULL_REQUEST_URL_MAX)
    .optional(),
});
export type SdkSetupLocalReportRequest = z.infer<
  typeof sdkSetupLocalReportRequestSchema
>;

/** The attempt as it ended: `reported`, with its pull request when one was named. */
export const sdkSetupLocalReportResponseSchema = z.strictObject({
  attempt: sdkSetupAttemptViewSchema,
});
export type SdkSetupLocalReportResponse = z.infer<
  typeof sdkSetupLocalReportResponseSchema
>;
