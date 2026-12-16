import {
  FEEDBACK_SLUG_PATTERN,
  type ReadinessCheckQuestion,
} from '@agentrail/contracts';
import type { DatabaseConfig } from '@agentrail/db';
import {
  SIMULATION_RUN_TOKEN_LOCAL_SECRET as LOCAL_RUN_TOKEN_SECRET,
  SIMULATION_RUNNER_LOCAL_SECRET as LOCAL_RUNNER_SECRET,
  READINESS_WORKER_LOCAL_SECRET as LOCAL_READINESS_SECRET,
  SDK_SETUP_RUNNER_LOCAL_SECRET as LOCAL_SDK_SETUP_RUNNER_SECRET,
} from '@agentrail/simulation-tokens';
import { z } from 'zod';

import { ConfigurationError } from '../errors/index.js';
import {
  SDK_SETUP_CAPS,
  type SdkSetupCaps,
} from '../modules/sdk-setup/attempt-settings.js';
import {
  parseSdkSetupOrganizationIds,
  type SdkSetupSwitch,
} from '../modules/sdk-setup/availability.js';
import {
  MODEL_PROVIDERS,
  type ModelProvider,
  type QuestionModel,
} from '../ports/model-client.js';
import {
  MAX_CALLS_PER_RUN_DEFAULT,
  NEW_EVENTS_PER_RUN,
  TARGET_EVENTS_PER_RUN_DEFAULT,
} from '../modules/journey-linking/run-limits.js';
import {
  journeyRunTruthPairingsSetting,
  type JourneyRunTruthPairing,
} from './journey-run-truth-pairings.js';

export const positiveInteger = (key: string) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, `${key} must be a positive integer`)
    .transform(Number)
    .refine((value) => Number.isSafeInteger(value) && value > 0, {
      message: `${key} must be a positive integer`,
    });

export const boundedPositiveInteger = (
  key: string,
  minimum: number,
  maximum: number,
  defaultValue: number,
) =>
  z
    .string()
    .trim()
    .regex(
      /^\d+$/,
      `${key} must be an integer between ${minimum} and ${maximum}`,
    )
    .transform(Number)
    .refine(
      (value) =>
        Number.isSafeInteger(value) && value >= minimum && value <= maximum,
      {
        message: `${key} must be an integer between ${minimum} and ${maximum}`,
      },
    )
    .catch(defaultValue);

/**
 * What one API process registers (`src/roles.ts`): `all`, every role at
 * once, as before roles existed and as a developer machine runs it; `web`,
 * the routes people and agents call; `ingest`, the capture routes only;
 * `worker`, Inngest's functions; `ingest-worker`, the raw-event queue's
 * consumer, which answers a liveness check alone.
 */
export const ARGUS_ROLES = [
  'all',
  'web',
  'ingest',
  'ingest-worker',
  'worker',
] as const;
// Hosted applications may register additional roles with their own route plans.
export interface RoleSets {
  core: (typeof ARGUS_ROLES)[number];
}
export type ArgusRole = RoleSets[keyof RoleSets];
/** Where `AGENTRAIL_ROLE` is unset: a developer machine, a test. */
export const ARGUS_ROLE_DEFAULT: ArgusRole = 'all';
/** The raw ClickHouse users a process may hold a password for. */
export type RawClickHouseUser = 'ingest' | 'linker' | 'dashboard' | 'maintain';

export interface RawClickHouseConfig {
  readonly url: string;
  readonly passwords: Readonly<Partial<Record<RawClickHouseUser, string>>>;
}

/**
 * The raw-event queue (`RAW_QUEUE_*`): where capture sends a call in the
 * queue modes, and the ingest worker consumes. The dead-letter queue takes
 * the messages the worker cannot store.
 */
export interface RawQueueConfig {
  readonly url: string;
  readonly deadLetterUrl: string;
  readonly region: string;
}

/** Capture and checkpoints send observations separately from raw events. */
export interface TrustQueueConfig {
  readonly url: string;
  readonly deadLetterUrl: string;
  readonly region: string;
}

/** Queue-only capture's switch and what it needs (`rawQueueOnlyConfigOf`). */
export interface RawQueueOnlyConfig {
  /** `RAW_WORKER_METRICS_NAMESPACE`. */
  readonly workerMetricsNamespace: string;
}

export const RAW_INGEST_TASKS_DEFAULT = 1;
/**
 * How many workspaces journey linking links at once across the environment
 * (`RAW_LINK_CAPACITY`). One workspace is still never linked twice at once.
 */
export const RAW_LINK_CAPACITY_DEFAULT = 4;

// Scenario asks: Sonnet 5.5 read closest to people's asks in the 2026-11-09
// test against Opus 5, GPT-6 Luna, Gemini 4 Argon and Kimi K3.1, at a third
// of Opus 5's cost per call.
const SETUP_GENERATION_MODEL_DEFAULT = 'claude-sonnet-5-5';
const SETUP_GENERATION_MAX_TOKENS_DEFAULT = 16_000;
// A listed company is scanned again a week after its last scan, unless the
// deployment that runs a leaderboard says otherwise.
export const LEADERBOARD_RESCAN_INTERVAL_DAYS_DEFAULT = 7;

/**
 * The three numbers the simulation runtime has, each tunable, each with a safe
 * default, and none of them enforced anywhere else. A number with no
 * evidence behind it that becomes a database CHECK can no longer be
 * revisited by changing a setting.
 *
 *   time budget   30 minutes is a starting point to
 *                 be revisited against real runs, not a measured limit. Frozen
 *                 onto each run at acceptance, so changing it never rewrites
 *                 what an earlier run ran under.
 *   lease         Convention: 60s, renewed by a heartbeat every 20s.
 *   max attempts  A GUESS. Enough to survive one machine dying; small enough
 *                 that a run which can never succeed stops instead of being
 *                 claimed ahead of real work forever, since work is handed
 *                 out oldest first. It does not survive a source host that is
 *                 briefly down: a requeued run keeps its `created_at`, so it
 *                 is claimed again at once, and a short outage can use up
 *                 every attempt.
 */
const simulationTunables = {
  SIMULATION_TIME_BUDGET_SECONDS: [60, 6 * 60 * 60, 30 * 60],
  SIMULATION_LEASE_SECONDS: [10, 3600, 60],
  SIMULATION_MAX_ATTEMPTS: [1, 10, 3],
} as const satisfies Record<string, readonly [number, number, number]>;

/**
 * SDK setup's cap: running
 * attempts per workspace, and Cloud attempts per organization per UTC day.
 * The defaults are the product doc's numbers.
 */
const sdkSetupTunables = {
  SDK_SETUP_RUNNING_PER_WORKSPACE: [1, 50, SDK_SETUP_CAPS.runningPerWorkspace],
  SDK_SETUP_ATTEMPTS_PER_DAY: [1, 1000, SDK_SETUP_CAPS.attemptsPerDay],
} as const satisfies Record<string, readonly [number, number, number]>;

const journeyShadowTunables = {
  JOURNEY_SHADOW_INTERVAL_MS: [1_000, 3_600_000, 60_000],
} as const satisfies Record<string, readonly [number, number, number]>;

/** A run's call cap and event target; the target never passes a run's new-event cap. */
const journeyLinkingTunables = {
  JOURNEY_LINKING_MAX_CALLS_PER_RUN: [1, 50_000, MAX_CALLS_PER_RUN_DEFAULT],
  JOURNEY_LINKING_TARGET_EVENTS_PER_RUN: [
    1,
    NEW_EVENTS_PER_RUN,
    TARGET_EVENTS_PER_RUN_DEFAULT,
  ],
} as const satisfies Record<string, readonly [number, number, number]>;

/**
 * A readiness site-fact question's model, `cloudflare:<model>`: the questions
 * are Clef's closed questions, so Workers AI is the one provider. A malformed
 * value falls back to the measured default and is named on stderr.
 */
export const SITE_FACT_MODEL_PATTERN =
  /^cloudflare:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const siteFactModelSchema = z
  .string()
  .trim()
  .regex(SITE_FACT_MODEL_PATTERN)
  .catch('cloudflare:clef');

/**
 * A readiness model question's route through the model router
 * (`adapters/models/router.ts`), `provider:model`: Anthropic and OpenAI by
 * their model ids, Azure OpenAI by its deployment's name where a deployment
 * supplies Azure's credentials. A malformed value falls back to the
 * question's default and is named on stderr.
 */
export const MODEL_ROUTE_PATTERN =
  /^(anthropic|openai|azure):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const modelRouteSchema = (fallback: string) =>
  z.string().trim().regex(MODEL_ROUTE_PATTERN).catch(fallback);

/**
 * Public scans' questions: GPT-6.1 Terra, chosen without a lab of its own,
 * on OpenAI's own API with the deployment's OPENAI_API_KEY. A deployment
 * routes them elsewhere by setting the route.
 */
const PUBLIC_MODEL_ROUTE = 'openai:gpt-6.1-terra';

/**
 * Ask Agentrail's model route: GPT-6.1 Terra through OpenAI's Responses API,
 * with the deployment's OPENAI_API_KEY. Answer execution needs the route's
 * provider credentials; saved chat history does not. Claude Haiku 5.5
 * (`anthropic:claude-haiku-5-5`) answers on ANTHROPIC_API_KEY instead.
 */
export const ASK_AGENTRAIL_MODEL_ROUTE = 'openai:gpt-6.1-terra';

/**
 * Each readiness model question's route, for a workspace's scans and for
 * public ones (the leaderboard's: a visitor's, an operator's, the hourly
 * job's). A workspace's routes are the measured ones: the product term Claude
 * Haiku 5.5, closest to the reference terms in the product-term lab
 * (2026-10-11); the summary GPT-6 Luna, which stayed within the facts it was
 * given on the summary lab's 8 sites (2026-10-11). The company category is
 * asked of public scans only. Each OpenAI model is asked of OpenAI's own
 * API; a deployment with Azure OpenAI sets the routes to `azure:<model>`, a
 * deployment named for the model.
 */
export const READINESS_MODEL_ROUTES = {
  summary: {
    workspace: ['READINESS_SUMMARY_MODEL', 'openai:gpt-6-luna'],
    public: ['READINESS_PUBLIC_SUMMARY_MODEL', PUBLIC_MODEL_ROUTE],
  },
  productTerm: {
    workspace: ['READINESS_PRODUCT_TERM_MODEL', 'anthropic:claude-haiku-5-5'],
    public: ['READINESS_PUBLIC_PRODUCT_TERM_MODEL', PUBLIC_MODEL_ROUTE],
  },
  companyCategory: ['READINESS_COMPANY_CATEGORY_MODEL', PUBLIC_MODEL_ROUTE],
} as const;

/**
 * The Brand Vault understanding's two questions, each a `[setting, default
 * route]` pair read with `modelRouteSchema`: the site reader (one call per
 * company) and the job lister (one per top line). Both are GPT-6 Luna, on
 * OpenAI's own API unless the deployment routes them, the cheapest family that passed the 2026-11-20 re-run on seven
 * real companies (measured): 35 of 55 expected situations, Buildrunner's
 * caching as one job, $0.03 to read the seven sites and $0.04 to list their
 * jobs, Buildrunner read twice. Claude Haiku 5.5, the starting route, found
 * 24 and listed no caching job.
 */
export const BRAND_VAULT_MODEL_ROUTES = {
  siteReader: ['BRAND_VAULT_SITE_READER_MODEL', 'openai:gpt-6-luna'],
  jobLister: ['BRAND_VAULT_JOB_LISTER_MODEL', 'openai:gpt-6-luna'],
} as const;

/**
 * The processor outside research asks each line's alternatives question on.
 * `pro`, not "core first": six runs of one line returned 12, 2,
 * 13 and 1 alternatives on core and 9 and 20 on pro, which alone held the
 * answer key's items run to run.
 */
export const BRAND_VAULT_ALTERNATIVES_PROCESSOR = [
  'BRAND_VAULT_ALTERNATIVES_PROCESSOR',
  'pro',
] as const;

/**
 * Brand discovery's acting agents: each role's route, `provider:model`.
 * Claude Code drives every one in the discovery image, so each route names
 * Anthropic. The sign-up agent, the sign-in step and the key maker start on
 * Sonnet 5.5; the explorer and the attempt
 * agent on Opus 5.5 (design addendum 17). Task builders name a role, never a
 * model: the attempt's row keeps its role's route, and the router turns it
 * into the model, its host and its key.
 */
export const BRAND_DISCOVERY_MODEL_ROUTES = {
  signUpAgent: [
    'BRAND_DISCOVERY_SIGN_UP_AGENT_MODEL',
    'anthropic:claude-sonnet-5-5',
  ],
  signInStep: [
    'BRAND_DISCOVERY_SIGN_IN_STEP_MODEL',
    'anthropic:claude-sonnet-5-5',
  ],
  keyMaker: ['BRAND_DISCOVERY_KEY_MAKER_MODEL', 'anthropic:claude-sonnet-5-5'],
  explorer: ['BRAND_DISCOVERY_EXPLORER_MODEL', 'anthropic:claude-opus-5-5'],
  attemptAgent: [
    'BRAND_DISCOVERY_ATTEMPT_AGENT_MODEL',
    'anthropic:claude-opus-5-5',
  ],
} as const;

/** An acting agent of brand discovery, named by a task builder. */
export type BrandDiscoveryRole = keyof typeof BRAND_DISCOVERY_MODEL_ROUTES;

/**
 * The ask check's model, a `[setting, default route]` pair read with
 * `modelRouteSchema`: one closed question per unnamed ask, on a family other
 * than the ask writer's. GPT-6 Luna until the ask check's test measures the
 * families.
 */
export const SCENARIO_ASK_CHECK_MODEL_ROUTE = [
  'SCENARIO_ASK_CHECK_MODEL',
  'openai:gpt-6-luna',
] as const;

/**
 * Each site-fact question's model, as the site-facts lab measured it
 * (2026-10-11): Clef, about the best accuracy at the lowest cost.
 */
export const SITE_FACT_MODEL_SETTINGS = {
  api: 'READINESS_SITE_FACT_API_MODEL',
  style: 'READINESS_SITE_FACT_API_STYLE_MODEL',
  developer: 'READINESS_SITE_FACT_DEVELOPER_MODEL',
  paid: 'READINESS_SITE_FACT_PAID_MODEL',
} as const;

/**
 * Each check question's model, as measured on the captured sites
 * (2026-10-11): Clef matched as many published verdicts as Claude Haiku 5.5,
 * and is the provider site facts already use.
 */
export const CHECK_QUESTION_MODEL_SETTINGS = {
  'public-api-docs': 'READINESS_CHECK_PUBLIC_API_DOCS_MODEL',
  'developer-portal': 'READINESS_CHECK_DEVELOPER_PORTAL_MODEL',
  'onboarding-signals': 'READINESS_CHECK_ONBOARDING_SIGNALS_MODEL',
} as const satisfies Record<ReadinessCheckQuestion, string>;

/**
 * The model the run's default persona answers the agent with,
 * `cloudflare:<Workers AI model path>`: Gemma answered the persona lab's
 * questions as the rules ask (2026-10-19). A malformed value falls back to
 * the measured default and is named on stderr.
 */
export const PERSONA_MODEL_PATTERN =
  /^cloudflare:@cf\/[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const personaModelSchema = z
  .string()
  .trim()
  .regex(PERSONA_MODEL_PATTERN)
  .catch('cloudflare:@cf/google/gemma-4-26b-a4b-it')
  .transform((value) => value.slice('cloudflare:'.length));

/**
 * One request to a model provider, as judging measured it: 180 seconds.
 * Readiness's questions and the persona's replies are held to it too.
 */
const JUDGING_REQUEST_TIMEOUT_MS = 180_000;
const PERSONA_DEADLINE_MS = 330_000;

/** One send to Customer.io, the same bound as a WorkOS HTTP call. */
const CUSTOMER_IO_REQUEST_TIMEOUT_MS = 10_000;

/** One call to Slack, Linear or GitHub: the bound Customer.io's sends have. */
const INTEGRATION_REQUEST_TIMEOUT_MS = CUSTOMER_IO_REQUEST_TIMEOUT_MS;

/**
 * The integration token key a developer machine uses: published here, so it
 * is named on stderr whenever it is in force, and a deployed environment that
 * configures a vendor refuses it (`validateDeployedConfig`).
 */
export const INTEGRATION_TOKEN_LOCAL_KEY =
  'YXJndXMtbG9jYWwtaW50ZWdyYXRpb24ta2V5LTAwMDE=';

/**
 * The session secret a developer machine and the tests use when
 * `SESSION_SECRET` is unset: published here, so self-hosted refuses it.
 */
export const LOCAL_SESSION_SECRET =
  'agentrail-local-session-secret-published-not-for-deployment';

const SMTP_TIMEOUT_MS = 10_000;

/**
 * Who emails invitations and sign-in codes where an external sign-in issues
 * them: the sign-in provider itself, or the API through Customer.io. Read by
 * the deployment that runs that sign-in; Core's own sign-in sends its mail
 * over SMTP.
 */
export type AuthEmailSender = 'workos' | 'customerio';

/** 32 bytes, base64: AES-256 takes exactly that. */
const integrationTokenKeySchema = z
  .string()
  .trim()
  .refine((value) => Buffer.from(value, 'base64').length === 32, {
    message: 'INTEGRATION_TOKEN_KEY must be 32 bytes, base64',
  });

const providerModelSchema = (fallback: string) =>
  z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
    .catch(fallback);

const portSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'PORT must be an integer between 0 and 65535')
  .transform(Number)
  .refine(
    (value) => Number.isSafeInteger(value) && value >= 0 && value <= 65_535,
    {
      message: 'PORT must be an integer between 0 and 65535',
    },
  );

const databaseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, context) => {
    const url = URL.parse(value);
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname
    ) {
      context.addIssue({
        code: 'custom',
        message: 'DATABASE_URL must contain valid URLs',
      });
    }
  });

export function httpsUrlSchema(
  key: string,
  options: { originOnly?: boolean } = {},
) {
  return z
    .string()
    .trim()
    .min(1)
    .transform((value, context) => {
      const url = URL.parse(value);
      if (
        !url ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (options.originOnly && url.pathname !== '/')
      ) {
        context.addIssue({
          code: 'custom',
          message: `${key} must be a valid HTTPS URL`,
        });
        return z.NEVER;
      }
      return url.href;
    });
}

/**
 * The sign-in server's signing key: a private P-256 JSON Web Key. A public-only key cannot sign.
 */
export const signingJwkSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, context) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      context.addIssue({
        code: 'custom',
        message: 'MCP_AUTH_SIGNING_JWK must be a JSON Web Key',
      });
      return z.NEVER;
    }
    const key = z
      .object({
        kty: z.literal('EC'),
        crv: z.literal('P-256'),
        x: z.string().min(1),
        y: z.string().min(1),
        d: z.string().min(1),
        kid: z.string().min(1),
        use: z.literal('sig').optional(),
        alg: z.literal('ES256').optional(),
      })
      .strict()
      .safeParse(parsed);
    if (!key.success) {
      context.addIssue({
        code: 'custom',
        message:
          'MCP_AUTH_SIGNING_JWK must be a private P-256 key (kty EC, crv P-256, with d and kid)',
      });
      return z.NEVER;
    }
    return key.data;
  });

/** Comma-separated; the first signs, the rest still verify, for rotation. */
export const cookieKeysSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, context) => {
    const [first, ...rest] = value.split(',').map((key) => key.trim());
    const keys = first === undefined ? [] : [first, ...rest];
    if (first === undefined || keys.some((key) => key.length < 32)) {
      context.addIssue({
        code: 'custom',
        message:
          'MCP_AUTH_COOKIE_KEYS must be comma-separated keys of at least 32 characters each',
      });
      return z.NEVER;
    }
    return [first, ...rest] as [string, ...string[]];
  });

/** An origin, HTTP or HTTPS so a local app can be named too. */
function webOriginSchema(key: string, subject = "the web app's origin") {
  return z
    .string()
    .trim()
    .min(1)
    .transform((value, context) => {
      const url = URL.parse(value);
      if (
        !url ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.origin !== value.replace(/\/$/u, '')
      ) {
        context.addIssue({
          code: 'custom',
          message: `${key} must be ${subject}`,
        });
        return z.NEVER;
      }
      return url.origin;
    });
}

const corsOriginsSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, context) => {
    const origins = value.split(',').map((origin) => origin.trim());
    for (const origin of origins) {
      const url = URL.parse(origin);
      if (
        !url ||
        !['http:', 'https:'].includes(url.protocol) ||
        url.origin !== origin
      ) {
        context.addIssue({
          code: 'custom',
          message: 'CORS_ALLOWED_ORIGINS must contain valid URLs',
        });
        return z.NEVER;
      }
    }
    return origins;
  });

function roleSchema(roles: readonly ArgusRole[]) {
  return z.enum(roles).optional();
}

const environmentSchema = z.object({
  APP_ENV: z.enum(['local', 'test', 'dev', 'prod', 'self-hosted']),
  // Required where deployed (`validateDeployedConfig`): each service names
  // the role its tasks run.
  AGENTRAIL_ROLE: roleSchema(ARGUS_ROLES),
  RAW_LINK_CAPACITY: positiveInteger('RAW_LINK_CAPACITY')
    .optional()
    .default(RAW_LINK_CAPACITY_DEFAULT),
  JOURNEY_LINKING_MAX_CALLS_PER_RUN: boundedPositiveInteger(
    'JOURNEY_LINKING_MAX_CALLS_PER_RUN',
    ...journeyLinkingTunables.JOURNEY_LINKING_MAX_CALLS_PER_RUN,
  ),
  JOURNEY_LINKING_TARGET_EVENTS_PER_RUN: boundedPositiveInteger(
    'JOURNEY_LINKING_TARGET_EVENTS_PER_RUN',
    ...journeyLinkingTunables.JOURNEY_LINKING_TARGET_EVENTS_PER_RUN,
  ),
  // SDK setup: off until the owner
  // turns it on per environment. A value that is not a boolean keeps the
  // safe side, and is named on stderr.
  SDK_SETUP_ENABLED: z.stringbool().catch(false),
  // Which organizations setup is on for while it is on, by local id, comma
  // separated; unset, every organization. Read by `sdkSetupSwitchOf`, which
  // stops the API on a value whose meaning is unclear.
  SDK_SETUP_ORG_IDS: z.string().optional(),
  SDK_SETUP_RUNNING_PER_WORKSPACE: boundedPositiveInteger(
    'SDK_SETUP_RUNNING_PER_WORKSPACE',
    ...sdkSetupTunables.SDK_SETUP_RUNNING_PER_WORKSPACE,
  ),
  SDK_SETUP_ATTEMPTS_PER_DAY: boundedPositiveInteger(
    'SDK_SETUP_ATTEMPTS_PER_DAY',
    ...sdkSetupTunables.SDK_SETUP_ATTEMPTS_PER_DAY,
  ),
  // The setup pool's Batch queue and job budget, published by the runner
  // stack; prod has no setup pool until its rollout step, so all three are
  // read only when set. Its records go in the simulation records bucket, so
  // its region is SIMULATION_RECORD_REGION.
  SDK_SETUP_BATCH_QUEUE: z.string().min(1).optional(),
  SDK_SETUP_BATCH_JOB_DEFINITION: z.string().min(1).optional(),
  SDK_SETUP_BATCH_CAPACITY: positiveInteger(
    'SDK_SETUP_BATCH_CAPACITY',
  ).optional(),
  // Loopback by default, matching the local Compose posture. Deployed
  // containers set 0.0.0.0 explicitly.
  HOST: z.string().trim().min(1).optional().default('127.0.0.1'),
  PORT: portSchema.optional().default(3001),
  CORS_ALLOWED_ORIGINS: corsOriginsSchema,
  CLOUDFRONT_ORIGIN_SECRET: z.string().min(1).optional(),
  DATABASE_URL: databaseUrlSchema,
  DATABASE_POOL_MAX: positiveInteger('DATABASE_POOL_MAX'),
  DATABASE_CONNECTION_TIMEOUT_MS: positiveInteger(
    'DATABASE_CONNECTION_TIMEOUT_MS',
  ),
  DATABASE_IDLE_TIMEOUT_MS: positiveInteger('DATABASE_IDLE_TIMEOUT_MS'),
  SIMULATION_TIME_BUDGET_SECONDS: boundedPositiveInteger(
    'SIMULATION_TIME_BUDGET_SECONDS',
    ...simulationTunables.SIMULATION_TIME_BUDGET_SECONDS,
  ),
  SIMULATION_LEASE_SECONDS: boundedPositiveInteger(
    'SIMULATION_LEASE_SECONDS',
    ...simulationTunables.SIMULATION_LEASE_SECONDS,
  ),
  SIMULATION_MAX_ATTEMPTS: boundedPositiveInteger(
    'SIMULATION_MAX_ATTEMPTS',
    ...simulationTunables.SIMULATION_MAX_ATTEMPTS,
  ),
  /**
   * Where a run's record is read back from. The runner writes it and this
   * reads it, so the two must name the same place: these mirror the runner's
   * `ARGUS_RECORD_ROOT` and `ARGUS_RECORD_STORAGE_PROFILE` and carry the same
   * defaults, so a developer machine needs neither set.
   */
  /**
   * Shared with the credential gateway, which verifies the run tokens this
   * mints. It has a local default so a developer machine needs no
   * configuration, and using that default is reported on stderr at every
   * start: a well-known signing secret is exactly the thing an operator has
   * to know is in use. Locally it does not block startup -- a simulation
   * setting has no business stopping the authentication and the other features
   * this process also serves. A deployed environment refuses to start without its
   * own value (`validateDeployedConfig`).
   */
  SIMULATION_RUN_TOKEN_SECRET: z.string().min(32).catch(LOCAL_RUN_TOKEN_SECRET),

  /**
   * Shared with every runner host. The three `/internal/simulations/*` routes
   * hand out prompt text and run tokens, so they are not open to anything that
   * can reach them; what a runner sends is a proof it holds this, never the
   * value. Same shape of default and the same warning as the token secret
   * above, and for the same reason.
   */
  SIMULATION_RUNNER_SECRET: z.string().min(32).catch(LOCAL_RUNNER_SECRET),

  // Compose's service name resolves only while the runner is on its network.
  SIMULATION_RUNNER_HOST: z.string().min(1).optional(),
  /**
   * Where the credential gateway is, addressed as a container on a runner
   * host can reach it -- not as this process can. The control plane resolves
   * it because the control plane is what knows where the gateway is deployed;
   * the runner is handed the answer and never holds one of its own.
   */
  SIMULATION_GATEWAY_BASE_URL: z
    .string()
    .url()
    .catch('http://host.docker.internal:3002'),

  SIMULATION_RECORD_ROOT: z.string().min(1).catch('/tmp/argus/records'),
  SIMULATION_RECORD_STORAGE_PROFILE: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .catch('local'),
  /**
   * The deployed bucket, mirroring the runner's `ARGUS_RECORD_BUCKET` and
   * `ARGUS_RECORD_REGION`. Set by the infrastructure stack, never by hand:
   * with a bucket the record is read from there, and its region has to be
   * given too. The credentials are this task's own role, which the AWS SDK
   * finds. Unset, the record is read from SIMULATION_RECORD_ROOT.
   */
  SIMULATION_RECORD_BUCKET: z.string().min(1).optional().catch(undefined),
  SIMULATION_RECORD_REGION: z.string().min(1).optional().catch(undefined),

  /**
   * Shared with every readiness worker, which stamps each call to the two
   * `/internal/agent-readiness/*` routes with a proof it holds this. Locally
   * the published development value stands in when it is unset. Deployed,
   * readiness runs only once this is set, and never with the published value
   * (`validateDeployedConfig`): until then the module is not registered.
   */
  READINESS_WORKER_SECRET: z.string().min(32).optional().catch(undefined),
  /**
   * Shared with every setup-pool runner, which stamps each call to the
   * `/internal/sdk-setup/*` routes with a proof it holds this; never the
   * simulation runners' secret, so neither pool can call the other's routes. Locally the published value
   * stands in when it is unset. Deployed, those routes are registered only
   * once it is set, and never with the published value
   * (`validateDeployedConfig`).
   */
  SDK_SETUP_RUNNER_SECRET: z.string().min(32).optional().catch(undefined),
  /** Deployed Batch queue and job budget, read from the readiness stack. */
  SIMULATION_BATCH_QUEUE: z.string().min(1).optional(),
  SIMULATION_BATCH_JOB_DEFINITION: z.string().min(1).optional(),
  SIMULATION_BATCH_CAPACITY: positiveInteger(
    'SIMULATION_BATCH_CAPACITY',
  ).optional(),
  READINESS_BATCH_QUEUE: z.string().min(1).optional(),
  READINESS_BATCH_JOB_DEFINITION: z.string().min(1).optional(),
  READINESS_BATCH_CAPACITY: positiveInteger(
    'READINESS_BATCH_CAPACITY',
  ).optional(),
  /**
   * Where scan evidence is read from and each scan's result written: the
   * worker's own `ARGUS_READINESS_EVIDENCE_ROOT` locally, with the same
   * default, or the deployed bucket and its region, which the infrastructure
   * stack sets. The credentials are this task's own role.
   */
  READINESS_EVIDENCE_ROOT: z.string().min(1).catch('/tmp/argus/readiness'),
  READINESS_EVIDENCE_BUCKET: z.string().min(1).optional().catch(undefined),
  READINESS_EVIDENCE_REGION: z.string().min(1).optional().catch(undefined),
  /**
   * Where the MCP and WebMCP payloads an Admin chose to capture are kept: a
   * folder locally, or the deployed bucket and its region, which the
   * infrastructure stack sets. The credentials are this task's own role.
   */
  AGENT_TOOL_PAYLOADS_ROOT: z
    .string()
    .min(1)
    .catch('/tmp/argus/agent-tool-payloads'),
  AGENT_TOOL_PAYLOADS_BUCKET: z.string().min(1).optional().catch(undefined),
  AGENT_TOOL_PAYLOADS_REGION: z.string().min(1).optional().catch(undefined),
  /**
   * Where the judge benchmark's copied runs, items, labels and answers are:
   * a local folder, or the deployed bucket and its region, which the
   * infrastructure stack sets. The admin panel's labelling page and
   * `support:judging-benchmark` read the same place.
   */
  JUDGING_BENCHMARK_ROOT: z
    .string()
    .min(1)
    .catch('/tmp/argus/judging-benchmark'),
  JUDGING_BENCHMARK_BUCKET: z.string().min(1).optional().catch(undefined),
  JUDGING_BENCHMARK_REGION: z.string().min(1).optional().catch(undefined),
  /**
   * Whether creating an organization asks for an invite code. Unset is `false`,
   * sign-up as it was. Only `true` or `false`: a gate read wrongly would open
   * or close sign-up in silence, so anything else stops the API and names the
   * key.
   */
  INVITE_CODE_REQUIRED: z
    .enum(['true', 'false'], {
      error: 'INVITE_CODE_REQUIRED must be true or false',
    })
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Whether the journeys list and summary read a journey's diagnostic flag
   * from `linked_journeys.diagnostic_only` rather than scanning its stored
   * events. Unset is `false`. Turned on only once `support:journey-raw-facts
   * backfill` reports nothing left: before that, journeys stored before the
   * column would all read as activity. Only `true` or `false`, so a typo
   * stops the API rather than showing a wrong summary.
   */
  JOURNEYS_DIAGNOSTIC_COLUMN: z
    .enum(['true', 'false'], {
      error: 'JOURNEYS_DIAGNOSTIC_COLUMN must be true or false',
    })
    .default('false')
    .transform((value) => value === 'true'),
  INNGEST_DEV: z.string().optional(),
  INNGEST_BASE_URL: webOriginSchema(
    'INNGEST_BASE_URL',
    "the Inngest server's origin",
  ).optional(),
  INNGEST_REALTIME_BASE_URL: webOriginSchema(
    'INNGEST_REALTIME_BASE_URL',
    'the browser-reachable Inngest realtime origin',
  ).optional(),
  INNGEST_EVENT_KEY: z.string().trim().min(1).optional(),
  INNGEST_SIGNING_KEY: z.string().trim().min(1).optional(),
  // Passed to the SDK explicitly so it never derives its environment from
  // ambient branch variables, which would silently route events elsewhere.
  INNGEST_ENV: z.string().trim().min(1).optional(),
  // Who signs people in: `local`, Core's own email-and-password sign-in, or
  // `workos`, the external sign-in a hosted deployment supplies and checks
  // (required in dev and prod). Unset, `local` on self-hosted and local, and
  // the external sign-in elsewhere (`authProviderOf`).
  AUTH_PROVIDER: z
    .enum(['workos', 'local'], {
      error: 'AUTH_PROVIDER must be workos or local',
    })
    .optional(),
  // Every key Core's own sign-in uses is derived from this one secret.
  SESSION_SECRET: z
    .string()
    .trim()
    .min(32, 'SESSION_SECRET must be at least 32 characters')
    .optional(),
  AGENTRAIL_ALLOW_SIGNUPS: z.enum(['true', 'false']).default('true'),
  // Core's outbound mail includes local authentication and journey alerts.
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_USER: z.string().trim().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  SMTP_FROM: z.string().trim().min(3).optional(),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  // The MCP server's URL where Core's own sign-in serves MCP hosts and the
  // CLI.
  MCP_RESOURCE: httpsUrlSchema('MCP_RESOURCE').optional(),
  // The sign-in server's keys for MCP hosts and the CLI. With Core's own
  // sign-in they are optional, derived from SESSION_SECRET when unset; with
  // an external sign-in, its deployment reads them to run this server in
  // place of its own. The CLI's client ID is the one it already has in the
  // environment, so released CLIs keep signing in.
  MCP_AUTH_SIGNING_JWK: signingJwkSchema.optional(),
  MCP_AUTH_COOKIE_KEYS: cookieKeysSchema.optional(),
  MCP_AUTH_CLI_CLIENT_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]{1,255}$/u)
    .optional(),
  // The web app's origin, which the MCP server's views link to.
  WEB_APP_URL: webOriginSchema('WEB_APP_URL').optional(),
  // The feedback hostname's origin. When set, feedback projects are served
  // and their public routes answer only on its host; unset, the feature is off.
  FEEDBACK_PUBLIC_URL: webOriginSchema(
    'FEEDBACK_PUBLIC_URL',
    "the feedback hostname's origin",
  ).optional(),
  // The slug of the feedback project in Agentrail's own workspace that
  // reports about Agentrail itself go to. Set, the MCP server offers
  // agents a tool to send one; it needs FEEDBACK_PUBLIC_URL.
  AGENTRAIL_FEEDBACK_SLUG: z
    .string()
    .regex(
      FEEDBACK_SLUG_PATTERN,
      'AGENTRAIL_FEEDBACK_SLUG must be a feedback project slug',
    )
    .optional(),
  PARALLEL_API_KEY: z.string().trim().min(1).optional(),
  EXA_API_KEY: z.string().trim().min(1).optional(),
  CONTEXT_DEV_API_KEY: z.string().trim().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().trim().min(1).optional(),
  /**
   * Sign-up runs' shared inbox. Required in dev and prod;
   * absent locally, a question that needs the inbox fails by name.
   */
  AGENTMAIL_API_KEY: z.string().trim().min(1).optional(),
  /**
   * The scenario questions' model: an Anthropic model id. Generation is
   * configured only with ANTHROPIC_API_KEY, so its config names Anthropic as
   * the provider (`setupGenerationConfigOf`).
   */
  SETUP_GENERATION_MODEL: providerModelSchema(
    SETUP_GENERATION_MODEL_DEFAULT,
  ).optional(),
  SETUP_GENERATION_MAX_TOKENS: boundedPositiveInteger(
    'SETUP_GENERATION_MAX_TOKENS',
    1_024,
    64_000,
    SETUP_GENERATION_MAX_TOKENS_DEFAULT,
  ),
  CLOUDFLARE_ACCOUNT_ID: z.string().trim().min(1).optional(),
  CLOUDFLARE_API_TOKEN: z.string().trim().min(1).optional(),
  READINESS_SITE_FACT_API_MODEL: siteFactModelSchema,
  READINESS_SITE_FACT_API_STYLE_MODEL: siteFactModelSchema,
  READINESS_SITE_FACT_DEVELOPER_MODEL: siteFactModelSchema,
  READINESS_SITE_FACT_PAID_MODEL: siteFactModelSchema,
  READINESS_CHECK_PUBLIC_API_DOCS_MODEL: siteFactModelSchema,
  READINESS_CHECK_DEVELOPER_PORTAL_MODEL: siteFactModelSchema,
  READINESS_CHECK_ONBOARDING_SIGNALS_MODEL: siteFactModelSchema,
  READINESS_SUMMARY_MODEL: modelRouteSchema(
    READINESS_MODEL_ROUTES.summary.workspace[1],
  ),
  READINESS_PUBLIC_SUMMARY_MODEL: modelRouteSchema(
    READINESS_MODEL_ROUTES.summary.public[1],
  ),
  READINESS_PRODUCT_TERM_MODEL: modelRouteSchema(
    READINESS_MODEL_ROUTES.productTerm.workspace[1],
  ),
  READINESS_PUBLIC_PRODUCT_TERM_MODEL: modelRouteSchema(
    READINESS_MODEL_ROUTES.productTerm.public[1],
  ),
  READINESS_COMPANY_CATEGORY_MODEL: modelRouteSchema(
    READINESS_MODEL_ROUTES.companyCategory[1],
  ),
  ASK_AGENTRAIL_MODEL: modelRouteSchema(ASK_AGENTRAIL_MODEL_ROUTE),
  BRAND_VAULT_SITE_READER_MODEL: modelRouteSchema(
    BRAND_VAULT_MODEL_ROUTES.siteReader[1],
  ),
  BRAND_VAULT_JOB_LISTER_MODEL: modelRouteSchema(
    BRAND_VAULT_MODEL_ROUTES.jobLister[1],
  ),
  [BRAND_VAULT_ALTERNATIVES_PROCESSOR[0]]: z
    .enum(['base', 'core', 'pro'])
    .catch(BRAND_VAULT_ALTERNATIVES_PROCESSOR[1]),
  SCENARIO_ASK_CHECK_MODEL: modelRouteSchema(SCENARIO_ASK_CHECK_MODEL_ROUTE[1]),
  OPENAI_API_KEY: z.string().trim().min(1).optional(),
  // Integrations: each vendor's
  // keys all or none. The token key encrypts stored tokens and signs the
  // connect state; locally the published key stands in and is named on
  // stderr, and a deployed environment with a vendor refuses it.
  INTEGRATION_TOKEN_KEY: integrationTokenKeySchema.catch(
    INTEGRATION_TOKEN_LOCAL_KEY,
  ),
  SLACK_CLIENT_ID: z.string().trim().min(1).optional(),
  SLACK_CLIENT_SECRET: z.string().trim().min(1).optional(),
  SLACK_SIGNING_SECRET: z.string().trim().min(1).optional(),
  LINEAR_CLIENT_ID: z.string().trim().min(1).optional(),
  LINEAR_CLIENT_SECRET: z.string().trim().min(1).optional(),
  LINEAR_WEBHOOK_SECRET: z.string().trim().min(1).optional(),
  GITHUB_APP_ID: z.string().trim().regex(/^\d+$/).optional(),
  GITHUB_APP_SLUG: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().trim().startsWith('-----BEGIN').optional(),
  GITHUB_APP_CLIENT_ID: z.string().trim().min(1).optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().trim().min(1).optional(),
  GITHUB_APP_WEBHOOK_SECRET: z.string().trim().min(1).optional(),
  // Agent journeys: all four or none. The API's own address comes from the
  // deployment, or a tunnel locally, so a sandbox outside our network can
  // report back.
  AGENT_JOURNEYS_DOCKER_IMAGE: z.string().trim().min(1).optional(),
  AGENT_JOURNEYS_VERCEL_TOKEN: z.string().trim().min(1).optional(),
  AGENT_JOURNEYS_VERCEL_TEAM_ID: z.string().trim().min(1).optional(),
  AGENT_JOURNEYS_VERCEL_PROJECT_ID: z.string().trim().min(1).optional(),
  AGENT_JOURNEYS_REPORT_SECRET: z.string().min(32).optional(),
  API_PUBLIC_URL: httpsUrlSchema('API_PUBLIC_URL', {
    originOnly: true,
  }).optional(),
  // Brand discovery's attempts: the image and the token secret, both or
  // neither; they run in the journeys' sandbox project, so the journeys'
  // settings must be set too. The margin is the time the recorder has after
  // the agent's budget to stop, mask and upload: five minutes, as a run's,
  // until measured.
  BRAND_DISCOVERY_IMAGE: z.string().trim().min(1).optional(),
  BRAND_DISCOVERY_TOKEN_SECRET: z.string().min(32).optional(),
  BRAND_ATTEMPT_MARGIN_SECONDS: positiveInteger(
    'BRAND_ATTEMPT_MARGIN_SECONDS',
  ).catch(300),
  // Where the Brand Vault's capture requests are read: the readiness worker
  // by default, or one sandbox per request from the collector image, which
  // `sandbox` needs, with brand discovery's settings.
  BRAND_CAPTURE_PATH: z.enum(['worker', 'sandbox']).default('worker'),
  BRAND_CAPTURE_IMAGE: z.string().trim().min(1).optional(),
  BRAND_DISCOVERY_SIGN_UP_AGENT_MODEL: modelRouteSchema(
    BRAND_DISCOVERY_MODEL_ROUTES.signUpAgent[1],
  ),
  BRAND_DISCOVERY_SIGN_IN_STEP_MODEL: modelRouteSchema(
    BRAND_DISCOVERY_MODEL_ROUTES.signInStep[1],
  ),
  BRAND_DISCOVERY_KEY_MAKER_MODEL: modelRouteSchema(
    BRAND_DISCOVERY_MODEL_ROUTES.keyMaker[1],
  ),
  BRAND_DISCOVERY_EXPLORER_MODEL: modelRouteSchema(
    BRAND_DISCOVERY_MODEL_ROUTES.explorer[1],
  ),
  BRAND_DISCOVERY_ATTEMPT_AGENT_MODEL: modelRouteSchema(
    BRAND_DISCOVERY_MODEL_ROUTES.attemptAgent[1],
  ),
  // Agentrail recording its own agent traffic into its own workspace: all
  // three or none, sent to this process's own collector at HOST and PORT. The
  // secret is a server source's (`ajs_`); the hash key is that workspace's;
  // the first-party secret is what Agentrail's own servers send in
  // `agentrail-first-party` so their calls are not recorded.
  JOURNEY_RECORDER_SECRET: z.string().trim().startsWith('ajs_').optional(),
  JOURNEY_RECORDER_HASH_KEY: z.string().trim().min(1).optional(),
  JOURNEY_SESSION_SOURCE_ENABLED: z.stringbool().catch(false),
  JOURNEY_SHADOW_ENABLED: z.stringbool().catch(false),
  JOURNEY_SHADOW_SECRET: z.string().trim().optional(),
  JOURNEY_SHADOW_HASH_KEY: z.string().trim().optional(),
  JOURNEY_SHADOW_INTERVAL_MS: boundedPositiveInteger(
    'JOURNEY_SHADOW_INTERVAL_MS',
    ...journeyShadowTunables.JOURNEY_SHADOW_INTERVAL_MS,
  ),
  JOURNEY_FIRST_PARTY_SECRET: z
    .string()
    .trim()
    .min(32, 'JOURNEY_FIRST_PARTY_SECRET must be at least 32 characters')
    .optional(),
  // Which runs' records are joined against which product's capture. Unset,
  // the join does not run.
  JOURNEY_RUN_TRUTH_PAIRINGS: journeyRunTruthPairingsSetting.optional(),
  SIMULATION_PERSONA_MODEL: personaModelSchema,
  GIT_COMMIT_SHA: z
    .string()
    .trim()
    .regex(
      /^[0-9a-f]{40}$/,
      'GIT_COMMIT_SHA must be a full 40-character Git SHA',
    )
    .optional(),
});

export type AppEnvironment = z.infer<typeof environmentSchema>['APP_ENV'];

export interface InngestConfig {
  isDev: boolean;
  baseUrl?: string;
  realtimeBaseUrl?: string;
  eventKey?: string;
  signingKey?: string;
  env?: string;
}

export interface StripeApiConfig {
  secretKey: string;
  webhookSecret?: string;
}

export interface ApiConfig {
  stripe?: StripeApiConfig;
  appEnv: AppEnvironment;
  /**
   * What this process registers (`src/roles.ts`). Always produced by
   * `loadConfig`; absent is `ARGUS_ROLE_DEFAULT`, so a test builds the whole
   * API without naming it.
   */
  role?: ArgusRole;
  rawClickHouse?: RawClickHouseConfig;
  /** The raw-event queue, where a hosted deployment's configuration sets one. */
  rawQueue?: RawQueueConfig;
  /** The Actor Trust queue, where a hosted deployment's configuration sets one. */
  trustQueue?: TrustQueueConfig;
  /**
   * Actor Trust's secret, from a hosted deployment's configuration: where
   * present, Actor Trust's workspace routes and jobs are built.
   */
  actorTrustSecret?: string;
  /**
   * The Actor Trust secret the current one replaced: actor tokens sealed
   * with a key derived from it still verify, and a stored workspace salt or webhook secret only
   * its key opens is stored again under the current key when next read.
   * Device bucket hashes and Self-Test tokens use the current secret alone.
   */
  actorTrustSecretPrevious?: string;
  /**
   * `AGENTRAIL_DOGFOOD_TRUST_ORG_ID` and `AGENTRAIL_DOGFOOD_TRUST_WORKSPACE_ID`:
   * Agentrail's own workspace, where its own sign-ups, API keys, app
   * approvals and invitation acceptances are evaluated in Shadow Mode.
   */
  dogfoodTrust?: { readonly orgId: string; readonly workspaceId: string };
  /**
   * `RAW_LINK_CAPACITY`. Always produced by `loadConfig`; absent is
   * `RAW_LINK_CAPACITY_DEFAULT`.
   */
  rawLinkCapacity?: number;
  /**
   * How much of a backlog each linking run takes
   * (`JOURNEY_LINKING_MAX_CALLS_PER_RUN`, `JOURNEY_LINKING_TARGET_EVENTS_PER_RUN`).
   * Always produced by `loadConfig`; absent is the service's defaults.
   */
  journeyLinking?: {
    maxCallsPerRun: number;
    targetEventsPerRun: number;
  };
  rawIngestTasks?: number;
  /** Enable only when every reader understands session.source. */
  writeSessionSource?: boolean;
  /** The raw archive's bucket, where one is configured. */
  rawArchive?: RawArchiveConfig;
  /**
   * `RAW_RETENTION_ENABLED` and `RAW_RETENTION_DRY_RUN`: the daily retention
   * of derived tables runs only when enabled, and only counts while a dry
   * run. Always produced by `loadConfig`; absent is disabled.
   */
  rawRetention?: { enabled: boolean; dryRun: boolean };
  /**
   * `RAW_QUEUE_ONLY_ENABLED` with the workers' metric namespace: whether an
   * operator may move a workspace into `clickhouse`, and where the
   * settlement guard reads the workers' circuit. Present only when on.
   */
  rawQueueOnly?: RawQueueOnlyConfig;
  host: string;
  port: number;
  corsAllowedOrigins: string[];
  cloudFrontOriginSecret?: string;
  inngest?: InngestConfig;
  externalAuth?: ExternalAuthConfig;
  /** Core's own sign-in: present exactly when `AUTH_PROVIDER` is `local`. */
  localAuth?: LocalAuthConfig;
  database: DatabaseConfig;
  sentryDsn?: string;
  gitCommitSha?: string;
  /**
   * Always produced by `loadConfig`. Optional on the type so a test can build
   * the smallest configuration its subject needs, and so the simulation module
   * is registered from the presence of its settings rather than from a flag.
   */
  simulations?: {
    batch?: WorkerBatchConfig | undefined;
    timeBudgetSeconds: number;
    leaseSeconds: number;
    maxAttempts: number;
    /** Shared with the credential gateway. Never logged, never returned. */
    runTokenSecret: string;
    /** Shared with every runner host. Never logged, never returned. */
    runnerSecret: string;
    runnerHost?: string;
    /**
     * `INTEGRATION_TOKEN_KEY`: test credentials are encrypted as integration
     * tokens are, and the claim decrypts a run's into its assignment.
     */
    testCredentialKey: Buffer;
    /**
     * Where a container reaches the gateway. May end in `/`:
     * `simulationRunTokenBaseUrl` trims trailing slashes.
     */
    gatewayBaseUrl: string;
    /** Where the runner put the records this reads back. */
    recordRoot: string;
    recordStorageProfile: string;
    /** Which runs are joined against which capture; absent, none is. */
    journeyRunTruthPairings?: readonly JourneyRunTruthPairing[];
    /** Deployed: the bucket the records are in, instead of `recordRoot`. */
    recordBucket?: string;
    recordRegion?: string;
    /** `API_PUBLIC_URL`: serves a connector inspection's client metadata document. */
    publicUrl?: string;
  };
  /**
   * Present when readiness runs: always locally and in tests, deployed only
   * once its worker secret is set. The module is registered from its presence.
   */
  readiness?: ReadinessConfig;
  /**
   * Present when the admin routes are served: always locally and in tests,
   * deployed only once their secret is set. Registered from its presence.
   */
  admin?: AdminConfig;
  /**
   * The judge benchmark's storage, for the admin panel's labelling page: the
   * local folder unless a bucket is set. Always present from the
   * environment; a configuration built by hand may leave it out, and the
   * labelling routes are then not registered.
   */
  judgingBenchmark?: JudgingBenchmarkStorage;
  /** Present when `FEEDBACK_PUBLIC_URL` is set. Registered from its presence. */
  feedback?: FeedbackConfig;
  /**
   * Whether creating an organization asks for an invite code. Always
   * produced by `loadConfig`; absent in a test that builds its own
   * configuration, which then asks for none, as `false` does.
   */
  inviteCodeRequired?: boolean;
  /**
   * SDK setup's switch and organization allowlist (`SDK_SETUP_ENABLED`,
   * `SDK_SETUP_ORG_IDS`): ask `sdkSetupAvailable`. Always produced by
   * `loadConfig`; absent is off.
   */
  sdkSetup?: SdkSetupSwitch;
  /**
   * `API_PUBLIC_URL`: this API's own origin, where the SDKs send. SDK setup's
   * instructions, Cloud and local, point the SDKs at it, so the setup switch
   * on needs it. Absent where it is not set.
   */
  publicUrl?: string;
  /**
   * SDK setup's cap and its setup pool. Always produced by
   * `loadConfig`, with the pool only where `SDK_SETUP_BATCH_*` are set;
   * absent in a test that builds its own configuration, which then runs
   * under `SDK_SETUP_CAPS` with no pool.
   */
  sdkSetupAttempts?: {
    readonly caps: SdkSetupCaps;
    readonly batch?: WorkerBatchConfig;
    /**
     * `SDK_SETUP_RUNNER_SECRET`, the setup pool's own: locally its published
     * value when unset; deployed and unset, absent, and the pool's routes
     * are not registered. Never logged, never returned.
     */
    readonly runnerSecret?: string;
  };
  /**
   * Whether the journeys pages read `linked_journeys.diagnostic_only`:
   * present only when `JOURNEYS_DIAGNOSTIC_COLUMN` is `true`. Absent, they
   * read the stored events.
   */
  journeysDiagnosticColumn?: boolean;
  /**
   * Where captured MCP and WebMCP payloads are kept. Always produced by
   * `loadConfig`; absent in a test that builds its own configuration, which
   * then keeps them in a folder of the system's temporary directory.
   */
  agentToolPayloads?: AgentToolPayloadsConfig;
  /**
   * Who emails an invitation. Always produced by `loadConfig`; absent in a
   * test that builds its own configuration, which then leaves it to WorkOS,
   * as `workos` does.
   */
  authEmailSender?: 'workos' | 'customerio';
  configurationDiagnostics?: readonly string[];
  /** Always produced by `loadConfig`; optional so a test builds only what it needs. */
  brandResearch?: BrandResearchConfig;
  setupGeneration?: SetupGenerationConfig;
  askAgentrail?: AskAgentrailConfig;
  /** Always produced by `loadConfig`; optional so a test builds only what it needs. */
  judging?: JudgingConfig;
  /** Always produced by `loadConfig`; optional so a test builds only what it needs. */
  simulationPersona?: SimulationPersonaConfig;
  customerIo?: CustomerIoConfig;
  /** Present when a hosted deployment's configuration names a sign-up Slack webhook. */
  signupSlack?: SignupSlackConfig;
  /** Present when the four `AGENT_JOURNEYS_*` keys are set. */
  agentJourneys?: AgentJourneysConfig;
  /** Present when both `BRAND_DISCOVERY_*` keys are set. */
  brandDiscovery?: BrandDiscoveryConfig;
  /** Always produced by `loadConfig`; optional so a test builds only what it needs. */
  brandCapture?: BrandCaptureConfig;
  /** Present when all three of the recorder's keys are set. */
  journeyRecorder?: JourneyRecorderConfig;
  /**
   * Always produced by `loadConfig`, with whichever vendors are configured;
   * optional so a test builds only what it needs.
   */
  integrations?: IntegrationsConfig;
  clickhouse?: { enabled: boolean; egressIps: readonly string[] };
  /** Present when a hosted deployment's configuration turns MCP Hosting on. */
  hosting?: HostingConfig;
}

/**
 * MCP Hosting on Google Cloud: non-secret facts only. The API reaches Google by
 * federation from its AWS task role, so no Google key is configured.
 */
export interface HostingConfig {
  readonly gcp: {
    readonly projectId: string;
    readonly projectNumber: string;
    readonly region: string;
    readonly sourcesBucket: string;
    readonly stagingBucket: string;
    readonly serviceAccounts: {
      readonly control: string;
      readonly buildUntrusted: string;
      readonly buildPush: string;
      readonly runtime: string;
    };
    readonly images: {
      readonly builder: string;
      readonly pushStep: string;
      readonly bootstrap: string;
      readonly forwarderRepository: string;
    };
    readonly network: { readonly network: string; readonly subnetwork: string };
    readonly maxImageBytes: number;
    readonly edge: {
      readonly domain: string;
      readonly urlMap: string;
      readonly certificateMap: string;
    };
  };
  readonly federation: {
    readonly poolId: string;
    readonly providerId: string;
    /** The region the task role's STS request is signed for. */
    readonly awsRegion: string;
  };
  /** `sha256:…`: the forwarder new revisions run. */
  readonly forwarderDigest: string;
  /** Where production forwarders send MCP spans. */
  readonly ingestionUrl: string;
}

/**
 * Slack, Linear and GitHub. A
 * vendor that is absent is not offered in this environment.
 */
export interface IntegrationsConfig {
  /** 32 bytes: encrypts stored tokens; the connect state's key derives from it. */
  tokenKey: Buffer;
  /** Where each vendor sends the browser back; set whenever a vendor is. */
  webAppUrl?: string;
  requestTimeoutMs: number;
  slack?: { clientId: string; clientSecret: string; signingSecret: string };
  linear?: { clientId: string; clientSecret: string; webhookSecret: string };
  github?: {
    appId: string;
    slug: string;
    privateKey: string;
    clientId: string;
    clientSecret: string;
    webhookSecret: string;
  };
}

/**
 * The run's default persona: its model on Workers AI, and Workers AI's keys.
 * Nothing checks the keys at start-up: without them every question the agent
 * asks is answered with a failure naming them.
 */
export interface SimulationPersonaConfig {
  /** The Workers AI model path, `@cf/<vendor>/<model>`. */
  model: string;
  /** How long one call to either model may take. */
  requestTimeoutMs: number;
  /**
   * The persona routes' deadline: under the load balancer's 360 s idle
   * timeout, with 30 s spare, so Gemma's 180 s and Claude's 60 s still leave
   * Claude's choice 90 s of waiting.
   */
  deadlineMs: number;
  /**
   * The time kept before the deadline for each model's last try, so a
   * rate limit is waited out only while that try can still finish. Gemma's
   * is its whole call timeout, 180 s: its slowest tries on prod were cut by
   * the old 120 s idle timeout (30 days to 17 Nov 2026, Sentry spans:
   * 120.0 s of 2,681), so its true slowest is above that. Claude's is 60 s,
   * above its slowest measured, 57.3 s of the API's 5,202 Anthropic calls.
   */
  lastTryMs: { readonly words: number; readonly choice: number };
  cloudflare?: { accountId: string; apiToken: string };
  /** Picks the persona's choice, a link and a page's nodes (Claude Haiku). */
  anthropicApiKey?: string;
  /**
   * Sign-up runs' mail: AgentMail's key, and the username of the one inbox
   * every attempt shares, by environment (`agentrail-<APP_ENV>`), so two
   * environments on one account never read each other's mail.
   */
  agentMail?: { apiKey: string; inbox: string };
}

/**
 * Agent journeys run in Vercel Sandbox and report back to this API. Claude
 * Code in the sandbox uses the API's own Anthropic key (decided 2026-10-12).
 */
export interface AgentJourneysConfig {
  vercel?: { token: string; teamId: string; projectId: string };
  dockerImage?: string;
  /** Signs and checks journey tokens; held by this API alone. */
  reportSecret: string;
  /** This API's origin, as the sandbox reaches it. */
  publicUrl: string;
  anthropicApiKey: string;
}

/**
 * Brand discovery's attempts run in the journeys' Vercel project
 * (`AgentJourneysConfig.vercel`), from the discovery image, and report to
 * this API's own address with a token signed by `tokenSecret`.
 */
export interface BrandDiscoveryConfig {
  /** The discovery image in Vercel's registry, pinned by digest. */
  image: string;
  /** Signs and checks attempt tokens; held by this API alone. */
  tokenSecret: string;
  /** The recorder's time after the agent's budget, in seconds. */
  marginSeconds: number;
  /** Each acting role's route, `provider:model`. */
  routes: Readonly<Record<BrandDiscoveryRole, string>>;
  /** The keys the router gives an acting agent's model host. */
  providers: ModelProvidersConfig;
}

/**
 * Where the Brand Vault's capture requests are read (`path`), and, where the
 * collector image is set, how a sandbox reads one: in the journeys' Vercel
 * project (`AgentJourneysConfig`), reporting with a capture token signed by
 * brand discovery's token secret, within the attempts' margin. The sandbox
 * routes and function are registered wherever the image is set, so a flip
 * back to `worker` lets requests already in a sandbox report.
 */
export interface BrandCaptureConfig {
  readonly path: 'worker' | 'sandbox';
  /** Present when `BRAND_CAPTURE_IMAGE` is set. */
  readonly sandbox?: {
    /** The collector image in Vercel's registry, pinned by digest. */
    readonly image: string;
    /** Signs and checks capture tokens: `BRAND_DISCOVERY_TOKEN_SECRET`. */
    readonly tokenSecret: string;
    /** The sandbox's time past the budget, and the token's past that. */
    readonly marginSeconds: number;
  };
}

/**
 * The App API key of this environment's Customer.io workspace. Nothing checks
 * it at start-up: an email asked for without it fails, naming the key.
 */
export interface CustomerIoConfig {
  apiKey: string;
  requestTimeoutMs: number;
}

/**
 * The Slack incoming webhook each new account is posted to. The URL is the
 * secret: whoever holds it can post to the channel.
 */
export interface SignupSlackConfig {
  webhookUrl: string;
  requestTimeoutMs: number;
}

/**
 * Judging asks each question's `MODEL` through the model router, with these
 * providers' keys; a question whose provider has no key stops the job naming
 * the setting.
 */
export interface JudgingConfig {
  providers: ModelProvidersConfig;
}

export type SiteFactQuestionKey = keyof typeof SITE_FACT_MODEL_SETTINGS;

export interface ReadinessConfig {
  readonly batch?: {
    readonly region: string;
    readonly jobQueue: string;
    readonly jobDefinition: string;
    readonly capacity: number;
  };
  /** Shared with every readiness worker. Never logged, never returned. */
  workerSecret: string;
  /**
   * The site-fact questions' models (`cloudflare:clef`) and Workers AI's
   * keys. Nothing checks the keys at start-up: without them every question
   * is undecided, naming the missing keys, and the scan is still scored.
   */
  siteFacts: {
    models: Readonly<Record<SiteFactQuestionKey, string>>;
    requestTimeoutMs: number;
    cloudflare?: { accountId: string; apiToken: string };
  };
  /**
   * The check questions' models (`cloudflare:clef`), asked through the same
   * Workers AI keys and timeout as the site facts.
   */
  checkQuestions: {
    models: Readonly<Record<ReadinessCheckQuestion, string>>;
  };
  /**
   * The outside lookups. Web search uses Parallel's key (`PARALLEL_API_KEY`,
   * shared with brand research); without it, web search is failed, naming
   * the setting, and the scan is still scored. The other sources need no key.
   */
  lookups: {
    requestTimeoutMs: number;
    parallelApiKey?: string;
  };
  /**
   * The model questions -- the summary, the brand search's product term, a
   * community company's category and name -- each routed `provider:model`
   * for a workspace's scans and for public ones (`READINESS_MODEL_ROUTES`),
   * and the providers' credentials. Nothing checks a key at start-up: a
   * question whose provider's key is not set is not asked, naming the key,
   * and the scan keeps its score.
   */
  models: {
    routes: {
      summary: ReadinessAudienceRoutes;
      productTerm: ReadinessAudienceRoutes;
      /** Asked of public scans only: a workspace's scan has no company to name. */
      companyCategory: string;
    };
    providers: ModelProvidersConfig;
  };
  /** Where evidence is read and results written without a bucket. */
  evidenceRoot: string;
  /** Deployed: the bucket the worker stores evidence in, instead of `evidenceRoot`. */
  evidenceBucket?: string;
  evidenceRegion?: string;
  /** Days after its last public scan started that a company is due again. */
  leaderboardRescanIntervalDays: number;
}

/** A model question's route for a workspace's scans and for public ones. */
export interface ReadinessAudienceRoutes {
  workspace: string;
  public: string;
}

/** What the model router (`adapters/models/router.ts`) asks each provider with. */
export interface ModelProvidersConfig {
  requestTimeoutMs: number;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  /** Azure OpenAI's v1 API, `https://<resource>.openai.azure.com/openai/v1/`. */
  azureOpenAiBaseUrl?: string;
  azureOpenAiApiKey?: string;
}

export interface AdminConfig {
  /** Shared with the admin panel. Never logged, never returned. */
  secret: string;
}

/** The judge benchmark's storage: the bucket when set, else the local folder. */
export interface JudgingBenchmarkStorage {
  root: string;
  bucket?: string;
  region?: string;
}

export function judgingBenchmarkStorageOf(value: {
  readonly JUDGING_BENCHMARK_ROOT: string;
  readonly JUDGING_BENCHMARK_BUCKET?: string | undefined;
  readonly JUDGING_BENCHMARK_REGION?: string | undefined;
}): JudgingBenchmarkStorage {
  return {
    root: value.JUDGING_BENCHMARK_ROOT,
    ...(value.JUDGING_BENCHMARK_BUCKET === undefined
      ? {}
      : { bucket: value.JUDGING_BENCHMARK_BUCKET }),
    ...(value.JUDGING_BENCHMARK_REGION === undefined
      ? {}
      : { region: value.JUDGING_BENCHMARK_REGION }),
  };
}

/**
 * The Brand Vault's research providers, each key optional: without one, that
 * provider's part of a research run ends `provider_not_configured`, logged
 * and reported, and the others answer. Each adapter's base URL, timeout and
 * Parallel's processor are constants in code.
 */
export interface BrandResearchConfig {
  /** The understanding questions' models (`BRAND_VAULT_MODEL_ROUTES`). */
  models: Readonly<
    Record<keyof typeof BRAND_VAULT_MODEL_ROUTES, QuestionModel>
  >;
  /** The alternatives question's processor (`BRAND_VAULT_ALTERNATIVES_PROCESSOR`). */
  alternativesProcessor: 'base' | 'core' | 'pro';
  parallelApiKey?: string;
  exaApiKey?: string;
  contextDevApiKey?: string;
}

export interface SetupGenerationConfig {
  /** Anthropic's key: generation is configured only where it is set. */
  apiKey: string;
  /** The scenario questions' model, `SETUP_GENERATION_MODEL`: Anthropic's. */
  model: QuestionModel;
  /** The ask check's model, `SCENARIO_ASK_CHECK_MODEL`. */
  askCheckModel: QuestionModel;
  maxTokens: number;
}

/**
 * Ask Agentrail's model and its provider's credentials. OpenAI's address is
 * the adapter's; Azure's is the resource's.
 */
export type AskAgentrailConfig =
  | { provider: 'anthropic'; model: string; apiKey: string }
  | { provider: 'openai'; model: string; apiKey: string }
  | { provider: 'azure'; model: string; baseUrl: string; apiKey: string };

export interface ExternalAuthConfig {
  apiKey: string;
  clientId: string;
  issuer: string;
  webhookSecret: string;
  webhookToleranceSeconds: number;
  webhookBodyLimitBytes: number;
  webhookHandoffTimeoutMs: number;
  httpTimeoutMs: number;
  jwtClockToleranceSeconds: number;
  agentAuth?: AgentAuthConfig;
  connectedApps?: ConnectedAppsConfig;
}

/** Tokens WorkOS issues to MCP hosts and the CLI for the MCP server. */
export interface ConnectedAppsConfig {
  resource: string;
  /**
   * The read-only MCP server: `readonly` under the resource, and a
   * resource of its own in WorkOS, so its tokens are good there alone.
   */
  readOnlyResource: string;
  authorizationServer: string;
  /** The web app's origin: where "Open in Agentrail" in a view goes. */
  webAppUrl: string;
  /**
   * Present when Agentrail's own sign-in server issues the tokens, whose
   * issuer is then the MCP server's origin.
   */
  ownServer?: OwnSignInServerConfig;
}

export interface OwnSignInServerConfig {
  signingJwk: z.infer<typeof signingJwkSchema>;
  cookieKeys: readonly [string, ...string[]];
  cliClientId: string;
}

export type AuthProvider = 'workos' | 'local';

/** Core's own sign-in (`AUTH_PROVIDER=local`). */
export interface LocalAuthConfig {
  readonly allowSignups: boolean;
  readonly sessionSecret: string;
  /** Where verification, reset and invitation links open. */
  readonly webAppUrl: string;
  /** From the web app's origin: plain HTTP only on a loopback host. */
  readonly cookiePolicy: 'https' | 'loopback_http';
  /** Absent only in `test`, where a test hands in its own mailer. */
  readonly smtp?: {
    readonly host: string;
    readonly port: number;
    readonly auth?: { readonly user: string; readonly pass: string };
    readonly from: string;
    readonly secure: boolean;
    readonly timeoutMs: number;
  };
  /**
   * The MCP server and its sign-in for MCP hosts and the CLI, where
   * `MCP_RESOURCE` is set. Keys not given are derived from the secret.
   */
  readonly connectedApps?: {
    readonly resource: string;
    readonly readOnlyResource: string;
    readonly webAppUrl: string;
    readonly cliClientId: string;
    readonly signingJwk?: OwnSignInServerConfig['signingJwk'];
    readonly cookieKeys?: OwnSignInServerConfig['cookieKeys'];
  };
}

/** The CLI's client ID where the deployment names none. */
export const DEFAULT_CLI_CLIENT_ID = 'agentrail-cli';

function readOnlyResourceOf(resource: string): string {
  return new URL('readonly', resource.endsWith('/') ? resource : `${resource}/`)
    .href;
}

export interface AgentAuthConfig {
  resource: string;
  authorizationServer: string;
  authMdSourceUrl: string;
}

export type Environment = Record<string, string | undefined>;
type ParsedEnvironment = z.infer<typeof environmentSchema>;

/**
 * Tunables whose value the environment supplied and the schema then replaced
 * with its default, named so the substitution is reported rather than silent.
 *
 * A tunable never blocks startup -- a pool size or a timeout is not a reason to
 * refuse to run -- but a value that was quietly ignored is a setting somebody
 * believes is in force. Naming the exact key is what closes that gap.
 */
/**
 * Keys whose configured value did not survive parsing, whatever the reason.
 *
 * A key that was never set and a key set to something unusable produce the
 * same running system, so they deserve the same line on stderr. Comparing the
 * parsed value with the raw one catches both without the schema having to
 * report which happened.
 */
function fellBackToADefault(
  environment: Environment,
  parsed: Record<string, unknown>,
  keys: readonly string[],
): string[] {
  return keys.filter((key) => environment[key] !== parsed[key]);
}

export function outOfRangeTunables(
  environment: Environment,
  tunables: Record<string, readonly [number, number, number]>,
): string[] {
  const named: string[] = [];
  for (const [key, [minimum, maximum]] of Object.entries(tunables)) {
    const raw = environment[key];
    if (raw === undefined) continue;
    const numeric = Number(raw.trim());
    if (
      !/^\d+$/.test(raw.trim()) ||
      !Number.isSafeInteger(numeric) ||
      numeric < minimum ||
      numeric > maximum
    ) {
      named.push(key);
    }
  }
  return named;
}

/** Provider names that would be sent verbatim; a malformed one is named on stderr. */
function providerNameDiagnostics(environment: Environment): string[] {
  const diagnostics: string[] = [];
  for (const [key, pattern] of [
    ['SETUP_GENERATION_MODEL', /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/],
    ...Object.values(SITE_FACT_MODEL_SETTINGS).map(
      (key) => [key, SITE_FACT_MODEL_PATTERN] as const,
    ),
    ...Object.values(CHECK_QUESTION_MODEL_SETTINGS).map(
      (key) => [key, SITE_FACT_MODEL_PATTERN] as const,
    ),
    ...[
      ...Object.values(READINESS_MODEL_ROUTES.summary),
      ...Object.values(READINESS_MODEL_ROUTES.productTerm),
      READINESS_MODEL_ROUTES.companyCategory,
      ...Object.values(BRAND_VAULT_MODEL_ROUTES),
      SCENARIO_ASK_CHECK_MODEL_ROUTE,
    ].map(([key]) => [key, MODEL_ROUTE_PATTERN] as const),
    ['ASK_AGENTRAIL_MODEL', MODEL_ROUTE_PATTERN],
    ['SIMULATION_PERSONA_MODEL', PERSONA_MODEL_PATTERN],
  ] as const) {
    const raw = environment[key]?.trim();
    if (raw !== undefined && !pattern.test(raw)) diagnostics.push(key);
  }
  return diagnostics;
}

function configurationError(
  environment: Environment,
  issue: z.core.$ZodIssue,
): ConfigurationError {
  const key = issue.path[0] ?? 'configuration';
  const value = environment[String(key)];
  if (!value?.trim()) {
    return new ConfigurationError(`${String(key)} is required`);
  }
  // Zod's own messages ("Invalid string: must match pattern ...") do not name
  // the key, and a failure that does not name its key cannot be acted on.
  return new ConfigurationError(
    issue.message.includes(String(key))
      ? issue.message
      : `${String(key)} ${issue.message}`,
  );
}

function validateInngestConfig(value: ParsedEnvironment): void {
  if (value.APP_ENV === 'local' && value.INNGEST_DEV !== '1') {
    throw new ConfigurationError('INNGEST_DEV must be 1 in local');
  }
  const managedInngestConfigured =
    value.INNGEST_EVENT_KEY || value.INNGEST_SIGNING_KEY || value.INNGEST_ENV;
  if (value.APP_ENV === 'local' && managedInngestConfigured) {
    throw new ConfigurationError('Local Inngest must not use managed keys');
  }
  if (
    value.APP_ENV === 'test' &&
    (value.INNGEST_DEV || managedInngestConfigured)
  ) {
    throw new ConfigurationError(
      'Test Inngest must not use Dev Server or managed keys',
    );
  }
}

/** Optional shared secrets: their keys, read the same way everywhere. */
type OptionalSecretKey = 'READINESS_WORKER_SECRET' | 'SDK_SETUP_RUNNER_SECRET';

/**
 * An optional shared secret, where deployed: unset is allowed; set, it must
 * be one the process will use, and never the published development value.
 * A deployment's own secrets are held to the same rule.
 */
export function validateOptionalSecret(
  environment: Environment,
  value: Readonly<Record<string, unknown>>,
  key: string,
  published: string | null,
): void {
  if (environment[key] === undefined) return;
  if (value[key] === undefined) {
    throw new ConfigurationError(`${key} must be at least 32 characters`);
  }
  if (published !== null && value[key] === published) {
    throw new ConfigurationError(
      `${key} must not be the published development value in deployed environments`,
    );
  }
}

/**
 * The two pools' secrets set to one value would let either pool's stamp
 * call the other's routes, which is what keeping them apart prevents.
 */
function refuseSharedRunnerSecret(value: ParsedEnvironment): void {
  if (
    value.SDK_SETUP_RUNNER_SECRET !== undefined &&
    value.SDK_SETUP_RUNNER_SECRET === value.SIMULATION_RUNNER_SECRET
  )
    throw new ConfigurationError(
      "SDK_SETUP_RUNNER_SECRET must differ from SIMULATION_RUNNER_SECRET, so neither pool can call the other's routes",
    );
}

/** Optional secrets that were set but did not parse, named on stderr locally. */
function unparsedOptionalSecrets(
  environment: Environment,
  value: ParsedEnvironment,
): OptionalSecretKey[] {
  return (
    ['READINESS_WORKER_SECRET', 'SDK_SETUP_RUNNER_SECRET'] as const
  ).filter((key) => environment[key] !== undefined && value[key] === undefined);
}

/** The published integration key, named only where a vendor would use it. */
function integrationKeyDiagnostics(
  environment: Environment,
  value: ParsedEnvironment,
): string[] {
  return configuresIntegrations(value)
    ? fellBackToADefault(environment, value, ['INTEGRATION_TOKEN_KEY'])
    : [];
}

function configuresIntegrations(value: ParsedEnvironment): boolean {
  return INTEGRATION_VENDOR_KEYS.some((key) => value[key] !== undefined);
}

function validateDeployedConfig(
  value: ParsedEnvironment,
  environment: Environment,
): void {
  const selfHosted = value.APP_ENV === 'self-hosted';
  if (!selfHosted && value.APP_ENV !== 'dev' && value.APP_ENV !== 'prod')
    return;
  if (value.PORT === 0) {
    throw new ConfigurationError(
      'PORT must be between 1 and 65535 in deployed environments',
    );
  }
  if (
    value.INNGEST_DEV !== undefined &&
    !(selfHosted && value.INNGEST_DEV === '0')
  ) {
    throw new ConfigurationError(
      'INNGEST_DEV is not allowed in deployed environments',
    );
  }
  const required = selfHosted
    ? ([
        'INNGEST_BASE_URL',
        'INNGEST_EVENT_KEY',
        'INNGEST_SIGNING_KEY',
      ] as const)
    : ([
        'INNGEST_EVENT_KEY',
        'INNGEST_SIGNING_KEY',
        'INNGEST_ENV',
        'GIT_COMMIT_SHA',
        'AGENTMAIL_API_KEY',
      ] as const);
  for (const key of required) {
    if (!value[key]) throw new ConfigurationError(`${key} is required`);
  }
  // The two secrets shared with the gateway and the runner hosts. They have a
  // local default so a developer machine needs no configuration, and that
  // default is published in this repository -- so a deployed environment that
  // left them unset would authenticate the routes that hand out prompt text
  // and mint provider-spending tokens with a constant anyone can read.
  //
  // A stderr warning is the right answer locally and the wrong one here,
  // which is why these are checked in the same place `INNGEST_SIGNING_KEY`
  // is: a signing secret should not be held to a weaker bar.
  for (const [key, published] of [
    ['SIMULATION_RUN_TOKEN_SECRET', LOCAL_RUN_TOKEN_SECRET],
    ['SIMULATION_RUNNER_SECRET', LOCAL_RUNNER_SECRET],
  ] as const) {
    if (!environment[key]) {
      throw new ConfigurationError(
        `${key} is required in deployed environments`,
      );
    }
    // Set, but set to the value in this repository. Anyone who can read the
    // source can then forge a stamp for the routes that hand out prompt text
    // and mint provider-spending tokens, so "configured" is not the bar.
    if (value[key] === published) {
      throw new ConfigurationError(
        `${key} must not be the published development value in deployed environments`,
      );
    }
  }
  // Readiness and the setup pool are off until their secrets are set, so
  // unset is allowed here. Set, each must be one this process will use: a
  // value that would not parse would otherwise turn the feature off without a
  // word, and a published one would let anyone who reads this repository
  // claim work.
  for (const [key, published] of [
    ['READINESS_WORKER_SECRET', LOCAL_READINESS_SECRET],
    ['SDK_SETUP_RUNNER_SECRET', LOCAL_SDK_SETUP_RUNNER_SECRET],
  ] as const) {
    validateOptionalSecret(environment, value, key, published);
  }
  refuseSharedRunnerSecret(value);
  // The published key would let anyone who reads this repository decrypt the
  // stored integration tokens and test credentials and forge a connect state.
  // Test credentials are stored wherever simulations run, which is every
  // deployed environment, with or without an integration vendor.
  if (!environment.INTEGRATION_TOKEN_KEY) {
    throw new ConfigurationError(
      'INTEGRATION_TOKEN_KEY is required in deployed environments: it encrypts integration tokens and test credentials',
    );
  }
  if (
    Buffer.from(value.INTEGRATION_TOKEN_KEY, 'base64').equals(
      Buffer.from(INTEGRATION_TOKEN_LOCAL_KEY, 'base64'),
    )
  ) {
    throw new ConfigurationError(
      'INTEGRATION_TOKEN_KEY must not be the published development value in deployed environments',
    );
  }
  // Each deployed service runs one role, and a service that forgot to say
  // which would otherwise run all of them: Inngest's functions beside the
  // load balancer's capture traffic.
  if (!selfHosted && value.AGENTRAIL_ROLE === undefined) {
    throw new ConfigurationError(
      'AGENTRAIL_ROLE is required in deployed environments',
    );
  }
}

/**
 * Setup is mandatory and its generation step has one provider in hosted
 * environments, so its key is required in `dev` and `prod`. In `test`, `local`,
 * and `self-hosted`, the API starts without it and reports setup/AI features
 * unavailable when no BYO key is configured.
 */
function validateSetupProviderConfig(value: ParsedEnvironment): void {
  if (
    value.APP_ENV === 'test' ||
    value.APP_ENV === 'local' ||
    value.APP_ENV === 'self-hosted'
  ) {
    return;
  }
  if (!value.ANTHROPIC_API_KEY) {
    throw new ConfigurationError('ANTHROPIC_API_KEY is required');
  }
}

/**
 * Who signs people in. Unset, Core's own sign-in on self-hosted and on a
 * developer machine (`local`); elsewhere (`test`, and `dev` and `prod`, the
 * hosted environments) the external sign-in, which the deployment or the
 * test supplies. A deployment that supplies one on developer machines too
 * names it the default (`LoadConfigOptions.defaultAuthProvider`).
 */
export function authProviderOf(
  value: {
    APP_ENV: ParsedEnvironment['APP_ENV'];
    AUTH_PROVIDER?: AuthProvider | undefined;
  },
  defaultAuthProvider?: AuthProvider,
): AuthProvider {
  if (value.AUTH_PROVIDER !== undefined) return value.AUTH_PROVIDER;
  if (value.APP_ENV === 'self-hosted') return 'local';
  if (defaultAuthProvider !== undefined) return defaultAuthProvider;
  return value.APP_ENV === 'local' ? 'local' : 'workos';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function validateLocalAuthConfig(
  value: ParsedEnvironment,
  provider: AuthProvider,
): void {
  if (
    provider === 'local' &&
    (value.APP_ENV === 'dev' || value.APP_ENV === 'prod')
  ) {
    throw new ConfigurationError(
      'AUTH_PROVIDER=local is for self-hosted, local and test: dev and prod sign in with WorkOS',
    );
  }
  if (provider !== 'local') return;
  if (value.APP_ENV === 'self-hosted') {
    // The published value would let anyone who reads this repository mint a
    // session for any account.
    if (!value.SESSION_SECRET) {
      throw new ConfigurationError(
        'SESSION_SECRET is required on self-hosted: run `openssl rand -hex 32`',
      );
    }
    if (value.SESSION_SECRET === LOCAL_SESSION_SECRET) {
      throw new ConfigurationError(
        'SESSION_SECRET must not be the published development value on self-hosted',
      );
    }
  }
  if (!value.WEB_APP_URL) {
    throw new ConfigurationError(
      'WEB_APP_URL is required with AUTH_PROVIDER=local: verification, reset and invitation links open there',
    );
  }
  const web = new URL(value.WEB_APP_URL);
  if (web.protocol === 'http:' && !LOOPBACK_HOSTS.has(web.hostname)) {
    throw new ConfigurationError(
      'WEB_APP_URL must be https with AUTH_PROVIDER=local, except on a loopback host',
    );
  }
  if (value.APP_ENV !== 'test') {
    for (const key of ['SMTP_HOST', 'SMTP_FROM'] as const) {
      if (!value[key]) {
        throw new ConfigurationError(
          `${key} is required with AUTH_PROVIDER=local: sign-in sends its links by email`,
        );
      }
    }
  }
  if ((value.SMTP_USER === undefined) !== (value.SMTP_PASS === undefined)) {
    throw new ConfigurationError('SMTP_USER and SMTP_PASS are set together');
  }
  if (
    (value.MCP_AUTH_SIGNING_JWK === undefined) !==
    (value.MCP_AUTH_COOKIE_KEYS === undefined)
  ) {
    throw new ConfigurationError(
      'MCP_AUTH_SIGNING_JWK and MCP_AUTH_COOKIE_KEYS are set together',
    );
  }
}

function localAuthConfigOf(
  value: ParsedEnvironment,
  provider: AuthProvider,
): LocalAuthConfig | undefined {
  if (provider !== 'local' || !value.WEB_APP_URL) return undefined;
  const web = new URL(value.WEB_APP_URL);
  const resource =
    value.MCP_RESOURCE ??
    (value.APP_ENV === 'self-hosted' ? new URL('/mcp', web).href : undefined);
  return {
    allowSignups: value.AGENTRAIL_ALLOW_SIGNUPS === 'true',
    sessionSecret: value.SESSION_SECRET ?? LOCAL_SESSION_SECRET,
    webAppUrl: value.WEB_APP_URL,
    cookiePolicy: web.protocol === 'http:' ? 'loopback_http' : 'https',
    ...(value.SMTP_HOST && value.SMTP_FROM
      ? {
          smtp: {
            host: value.SMTP_HOST,
            port: value.SMTP_PORT,
            ...(value.SMTP_USER && value.SMTP_PASS
              ? { auth: { user: value.SMTP_USER, pass: value.SMTP_PASS } }
              : {}),
            from: value.SMTP_FROM,
            secure: value.SMTP_SECURE === 'true',
            timeoutMs: SMTP_TIMEOUT_MS,
          },
        }
      : {}),
    ...(resource
      ? {
          connectedApps: {
            resource,
            readOnlyResource: readOnlyResourceOf(resource),
            webAppUrl: value.WEB_APP_URL,
            cliClientId: value.MCP_AUTH_CLI_CLIENT_ID ?? DEFAULT_CLI_CLIENT_ID,
            ...(value.MCP_AUTH_SIGNING_JWK && value.MCP_AUTH_COOKIE_KEYS
              ? {
                  signingJwk: value.MCP_AUTH_SIGNING_JWK,
                  cookieKeys: value.MCP_AUTH_COOKIE_KEYS,
                }
              : {}),
          },
        }
      : {}),
  };
}

function brandResearchConfigOf(value: ParsedEnvironment): BrandResearchConfig {
  return {
    models: {
      siteReader: questionModelOf(value.BRAND_VAULT_SITE_READER_MODEL),
      jobLister: questionModelOf(value.BRAND_VAULT_JOB_LISTER_MODEL),
    },
    alternativesProcessor: value.BRAND_VAULT_ALTERNATIVES_PROCESSOR,
    ...(value.PARALLEL_API_KEY
      ? { parallelApiKey: value.PARALLEL_API_KEY }
      : {}),
    ...(value.EXA_API_KEY ? { exaApiKey: value.EXA_API_KEY } : {}),
    ...(value.CONTEXT_DEV_API_KEY
      ? { contextDevApiKey: value.CONTEXT_DEV_API_KEY }
      : {}),
  };
}

function setupGenerationConfigOf(
  value: ParsedEnvironment,
): SetupGenerationConfig | undefined {
  if (!value.ANTHROPIC_API_KEY) return undefined;
  return {
    apiKey: value.ANTHROPIC_API_KEY,
    model: {
      provider: 'anthropic',
      id: value.SETUP_GENERATION_MODEL ?? SETUP_GENERATION_MODEL_DEFAULT,
    },
    askCheckModel: questionModelOf(value.SCENARIO_ASK_CHECK_MODEL),
    maxTokens: value.SETUP_GENERATION_MAX_TOKENS,
  };
}

/** Answer execution is configured only with the route's provider credentials. */
function askAgentrailConfigOf(
  value: ParsedEnvironment,
): AskAgentrailConfig | undefined {
  const { provider, model } = routeOf(value.ASK_AGENTRAIL_MODEL);
  switch (provider) {
    case 'anthropic':
      return value.ANTHROPIC_API_KEY
        ? { provider, model, apiKey: value.ANTHROPIC_API_KEY }
        : undefined;
    case 'openai':
      return value.OPENAI_API_KEY
        ? { provider, model, apiKey: value.OPENAI_API_KEY }
        : undefined;
    // Azure's credentials are a deployment's own: Core has none to give.
    case 'azure':
      return undefined;
  }
}

/** A route `MODEL_ROUTE_PATTERN` let through, as the model it asks. */
function questionModelOf(route: string): QuestionModel {
  const { provider, model } = routeOf(route);
  return { provider, id: model };
}

/** A route `MODEL_ROUTE_PATTERN` let through, split at its first colon. */
function routeOf(route: string): { provider: ModelProvider; model: string } {
  const colon = route.indexOf(':');
  const named = route.slice(0, colon);
  const provider = MODEL_PROVIDERS.find((known) => known === named);
  if (provider === undefined)
    throw new ConfigurationError(`the model route ${route} names no provider`);
  return { provider, model: route.slice(colon + 1) };
}

function judgingConfigOf(value: ParsedEnvironment): JudgingConfig {
  return { providers: modelProvidersConfigOf(value) };
}

/** The model router's providers, from whichever keys are set. */
function modelProvidersConfigOf(
  value: ParsedEnvironment,
): ModelProvidersConfig {
  return {
    requestTimeoutMs: JUDGING_REQUEST_TIMEOUT_MS,
    ...(value.ANTHROPIC_API_KEY
      ? { anthropicApiKey: value.ANTHROPIC_API_KEY }
      : {}),
    ...(value.OPENAI_API_KEY ? { openaiApiKey: value.OPENAI_API_KEY } : {}),
  };
}

function simulationPersonaConfigOf(
  value: ParsedEnvironment,
): SimulationPersonaConfig {
  return {
    model: value.SIMULATION_PERSONA_MODEL,
    requestTimeoutMs: JUDGING_REQUEST_TIMEOUT_MS,
    deadlineMs: PERSONA_DEADLINE_MS,
    lastTryMs: { words: 180_000, choice: 60_000 },
    ...(value.ANTHROPIC_API_KEY
      ? { anthropicApiKey: value.ANTHROPIC_API_KEY }
      : {}),
    ...(value.AGENTMAIL_API_KEY
      ? {
          agentMail: {
            apiKey: value.AGENTMAIL_API_KEY,
            inbox: `agentrail-${value.APP_ENV}`,
          },
        }
      : {}),
    ...(value.CLOUDFLARE_ACCOUNT_ID && value.CLOUDFLARE_API_TOKEN
      ? {
          cloudflare: {
            accountId: value.CLOUDFLARE_ACCOUNT_ID,
            apiToken: value.CLOUDFLARE_API_TOKEN,
          },
        }
      : {}),
  };
}

function inngestConfigOf(value: ParsedEnvironment): InngestConfig {
  if (value.APP_ENV === 'local' || value.APP_ENV === 'test') {
    return { isDev: value.APP_ENV === 'local' };
  }
  return {
    isDev: false,
    ...(value.APP_ENV === 'self-hosted' && value.INNGEST_BASE_URL
      ? { baseUrl: value.INNGEST_BASE_URL }
      : {}),
    ...(value.APP_ENV === 'self-hosted' && value.INNGEST_REALTIME_BASE_URL
      ? { realtimeBaseUrl: value.INNGEST_REALTIME_BASE_URL }
      : {}),
    ...(value.INNGEST_EVENT_KEY ? { eventKey: value.INNGEST_EVENT_KEY } : {}),
    ...(value.INNGEST_SIGNING_KEY
      ? { signingKey: value.INNGEST_SIGNING_KEY }
      : {}),
    ...(value.INNGEST_ENV ? { env: value.INNGEST_ENV } : {}),
  };
}

export interface WorkerBatchConfig {
  readonly jobQueue: string;
  readonly jobDefinition: string;
  readonly capacity: number;
  readonly region: string;
}

/** The setup pool's Batch queue: all three settings or none. */
function sdkSetupBatchSetting(
  value: ParsedEnvironment,
): WorkerBatchConfig | undefined {
  const jobQueue = value.SDK_SETUP_BATCH_QUEUE;
  const jobDefinition = value.SDK_SETUP_BATCH_JOB_DEFINITION;
  const capacity = value.SDK_SETUP_BATCH_CAPACITY;
  const region = value.SIMULATION_RECORD_REGION;
  if (
    jobQueue === undefined &&
    jobDefinition === undefined &&
    capacity === undefined
  )
    return undefined;
  if (!jobQueue || !jobDefinition || !capacity || !region)
    throw new ConfigurationError(
      'The SDK setup pool requires its queue, job definition, capacity and SIMULATION_RECORD_REGION',
    );
  return { jobQueue, jobDefinition, capacity, region };
}

function simulationBatchSetting(
  value: ParsedEnvironment,
): WorkerBatchConfig | undefined {
  const jobQueue = value.SIMULATION_BATCH_QUEUE;
  const jobDefinition = value.SIMULATION_BATCH_JOB_DEFINITION;
  const capacity = value.SIMULATION_BATCH_CAPACITY;
  const region = value.SIMULATION_RECORD_REGION;
  if (
    jobQueue === undefined &&
    jobDefinition === undefined &&
    capacity === undefined
  )
    return undefined;
  if (!jobQueue || !jobDefinition || !capacity || !region)
    throw new ConfigurationError(
      'Simulation Batch requires its queue, job definition, capacity and record region',
    );
  return { jobQueue, jobDefinition, capacity, region };
}

function readinessConfigOf(
  value: ParsedEnvironment,
): ReadinessConfig | undefined {
  const useLocalSecret = value.APP_ENV === 'local' || value.APP_ENV === 'test';
  const workerSecret =
    value.READINESS_WORKER_SECRET ??
    (useLocalSecret ? LOCAL_READINESS_SECRET : undefined);
  if (workerSecret === undefined) return undefined;
  const jobQueue = value.READINESS_BATCH_QUEUE;
  const jobDefinition = value.READINESS_BATCH_JOB_DEFINITION;
  const capacity = value.READINESS_BATCH_CAPACITY;
  const region = value.READINESS_EVIDENCE_REGION;
  const batch = [jobQueue, jobDefinition, capacity].some(
    (setting) => setting !== undefined,
  );
  if (batch && (!jobQueue || !jobDefinition || !capacity || !region))
    throw new ConfigurationError(
      'Readiness Batch requires its queue, job definition, capacity and evidence region',
    );
  return {
    workerSecret,
    ...(jobQueue && jobDefinition && capacity && region
      ? { batch: { jobQueue, jobDefinition, capacity, region } }
      : {}),
    siteFacts: {
      models: {
        api: value.READINESS_SITE_FACT_API_MODEL,
        style: value.READINESS_SITE_FACT_API_STYLE_MODEL,
        developer: value.READINESS_SITE_FACT_DEVELOPER_MODEL,
        paid: value.READINESS_SITE_FACT_PAID_MODEL,
      },
      requestTimeoutMs: JUDGING_REQUEST_TIMEOUT_MS,
      ...(value.CLOUDFLARE_ACCOUNT_ID && value.CLOUDFLARE_API_TOKEN
        ? {
            cloudflare: {
              accountId: value.CLOUDFLARE_ACCOUNT_ID,
              apiToken: value.CLOUDFLARE_API_TOKEN,
            },
          }
        : {}),
    },
    checkQuestions: {
      models: {
        'public-api-docs': value.READINESS_CHECK_PUBLIC_API_DOCS_MODEL,
        'developer-portal': value.READINESS_CHECK_DEVELOPER_PORTAL_MODEL,
        'onboarding-signals': value.READINESS_CHECK_ONBOARDING_SIGNALS_MODEL,
      },
    },
    lookups: {
      // The scoring job's one bound on an outside request, as for site facts.
      requestTimeoutMs: JUDGING_REQUEST_TIMEOUT_MS,
      ...(value.PARALLEL_API_KEY
        ? { parallelApiKey: value.PARALLEL_API_KEY }
        : {}),
    },
    models: {
      routes: {
        summary: {
          workspace: value.READINESS_SUMMARY_MODEL,
          public: value.READINESS_PUBLIC_SUMMARY_MODEL,
        },
        productTerm: {
          workspace: value.READINESS_PRODUCT_TERM_MODEL,
          public: value.READINESS_PUBLIC_PRODUCT_TERM_MODEL,
        },
        companyCategory: value.READINESS_COMPANY_CATEGORY_MODEL,
      },
      providers: modelProvidersConfigOf(value),
    },
    evidenceRoot: value.READINESS_EVIDENCE_ROOT,
    leaderboardRescanIntervalDays: LEADERBOARD_RESCAN_INTERVAL_DAYS_DEFAULT,
    ...(value.READINESS_EVIDENCE_BUCKET === undefined
      ? {}
      : { evidenceBucket: value.READINESS_EVIDENCE_BUCKET }),
    ...(value.READINESS_EVIDENCE_REGION === undefined
      ? {}
      : { evidenceRegion: value.READINESS_EVIDENCE_REGION }),
  };
}

/** Where the raw archive is kept: the environment's raw bucket and its region. */
export interface RawArchiveConfig {
  /** `RAW_ARCHIVE_ENABLED`: the nightly export is registered only when on. */
  enabled: boolean;
  bucket: string;
  region: string;
}

/** Where captured payloads are kept: a folder, or a bucket in a region. */
export interface AgentToolPayloadsConfig {
  root: string;
  bucket?: string;
  region?: string;
}

export interface FeedbackConfig {
  /** The feedback hostname's origin, which every project address is under. */
  publicUrl: string;
  /** The same hostname as a `Host` header carries it, port included. */
  host: string;
  /** Agentrail's own project, for reports about Agentrail. */
  agentrailSlug?: string;
}

function feedbackConfigOf(
  value: ParsedEnvironment,
): FeedbackConfig | undefined {
  if (value.FEEDBACK_PUBLIC_URL === undefined) {
    if (value.AGENTRAIL_FEEDBACK_SLUG !== undefined) {
      throw new ConfigurationError(
        'AGENTRAIL_FEEDBACK_SLUG needs FEEDBACK_PUBLIC_URL',
      );
    }
    return undefined;
  }
  return {
    publicUrl: value.FEEDBACK_PUBLIC_URL,
    host: new URL(value.FEEDBACK_PUBLIC_URL).host,
    ...(value.AGENTRAIL_FEEDBACK_SLUG === undefined
      ? {}
      : { agentrailSlug: value.AGENTRAIL_FEEDBACK_SLUG }),
  };
}

const AGENT_JOURNEY_KEYS = [
  'AGENT_JOURNEYS_VERCEL_TOKEN',
  'AGENT_JOURNEYS_VERCEL_TEAM_ID',
  'AGENT_JOURNEYS_VERCEL_PROJECT_ID',
  'AGENT_JOURNEYS_REPORT_SECRET',
] as const;

/** None of the four set: journeys are off. Some: a mistake, named. */
function agentJourneysConfigOf(
  value: ParsedEnvironment,
): AgentJourneysConfig | undefined {
  if (value.APP_ENV === 'self-hosted') {
    const dockerImage = value.AGENT_JOURNEYS_DOCKER_IMAGE;
    const reportSecret = value.AGENT_JOURNEYS_REPORT_SECRET;
    if (dockerImage === undefined && reportSecret === undefined)
      return undefined;
    const publicUrl = value.API_PUBLIC_URL;
    const anthropicApiKey = value.ANTHROPIC_API_KEY;
    if (!dockerImage || !reportSecret || !publicUrl || !anthropicApiKey)
      throw new ConfigurationError(
        'Local agent journeys require AGENT_JOURNEYS_DOCKER_IMAGE, AGENT_JOURNEYS_REPORT_SECRET, API_PUBLIC_URL and ANTHROPIC_API_KEY',
      );
    return { dockerImage, reportSecret, publicUrl, anthropicApiKey };
  }
  const set = AGENT_JOURNEY_KEYS.filter((key) => value[key] !== undefined);
  if (set.length === 0) return undefined;
  const needed = {
    AGENT_JOURNEYS_VERCEL_TOKEN: value.AGENT_JOURNEYS_VERCEL_TOKEN,
    AGENT_JOURNEYS_VERCEL_TEAM_ID: value.AGENT_JOURNEYS_VERCEL_TEAM_ID,
    AGENT_JOURNEYS_VERCEL_PROJECT_ID: value.AGENT_JOURNEYS_VERCEL_PROJECT_ID,
    AGENT_JOURNEYS_REPORT_SECRET: value.AGENT_JOURNEYS_REPORT_SECRET,
    API_PUBLIC_URL: value.API_PUBLIC_URL,
    ANTHROPIC_API_KEY: value.ANTHROPIC_API_KEY,
  };
  const {
    AGENT_JOURNEYS_VERCEL_TOKEN: token,
    AGENT_JOURNEYS_VERCEL_TEAM_ID: teamId,
    AGENT_JOURNEYS_VERCEL_PROJECT_ID: projectId,
    AGENT_JOURNEYS_REPORT_SECRET: reportSecret,
    API_PUBLIC_URL: publicUrl,
    ANTHROPIC_API_KEY: anthropicApiKey,
  } = needed;
  if (
    token === undefined ||
    teamId === undefined ||
    projectId === undefined ||
    reportSecret === undefined ||
    publicUrl === undefined ||
    anthropicApiKey === undefined
  ) {
    const missing = Object.entries(needed)
      .filter(([, setting]) => setting === undefined)
      .map(([key]) => key);
    throw new ConfigurationError(
      `Agent journeys are configured by ${set.join(', ')}, so ${missing.join(', ')} must be set too`,
    );
  }
  return {
    vercel: { token, teamId, projectId },
    reportSecret,
    publicUrl,
    anthropicApiKey,
  };
}

const BRAND_DISCOVERY_KEYS = [
  'BRAND_DISCOVERY_IMAGE',
  'BRAND_DISCOVERY_TOKEN_SECRET',
] as const;

/**
 * Neither key set: brand discovery's attempts are off. One: a mistake,
 * named. Both, without the journeys' settings it runs on: named too.
 */
function brandDiscoveryConfigOf(
  value: ParsedEnvironment,
  agentJourneys: AgentJourneysConfig | undefined,
): BrandDiscoveryConfig | undefined {
  const set = BRAND_DISCOVERY_KEYS.filter((key) => value[key] !== undefined);
  if (set.length === 0) return undefined;
  const image = value.BRAND_DISCOVERY_IMAGE;
  const tokenSecret = value.BRAND_DISCOVERY_TOKEN_SECRET;
  if (image === undefined || tokenSecret === undefined) {
    const missing = BRAND_DISCOVERY_KEYS.filter(
      (key) => value[key] === undefined,
    );
    throw new ConfigurationError(
      `Brand discovery is configured by ${set.join(', ')}, so ${missing.join(', ')} must be set too`,
    );
  }
  if (agentJourneys === undefined)
    throw new ConfigurationError(
      value.APP_ENV === 'self-hosted'
        ? 'Brand discovery requires AGENT_JOURNEYS_DOCKER_IMAGE, AGENT_JOURNEYS_REPORT_SECRET, API_PUBLIC_URL and ANTHROPIC_API_KEY'
        : "Brand discovery runs in the agent journeys' Vercel project, so AGENT_JOURNEYS_VERCEL_TOKEN, AGENT_JOURNEYS_VERCEL_TEAM_ID, AGENT_JOURNEYS_VERCEL_PROJECT_ID, AGENT_JOURNEYS_REPORT_SECRET, API_PUBLIC_URL and ANTHROPIC_API_KEY must be set too",
    );
  return {
    image,
    tokenSecret,
    marginSeconds: value.BRAND_ATTEMPT_MARGIN_SECONDS,
    routes: {
      signUpAgent: value.BRAND_DISCOVERY_SIGN_UP_AGENT_MODEL,
      signInStep: value.BRAND_DISCOVERY_SIGN_IN_STEP_MODEL,
      keyMaker: value.BRAND_DISCOVERY_KEY_MAKER_MODEL,
      explorer: value.BRAND_DISCOVERY_EXPLORER_MODEL,
      attemptAgent: value.BRAND_DISCOVERY_ATTEMPT_AGENT_MODEL,
    },
    providers: modelProvidersConfigOf(value),
  };
}

/**
 * No collector image: no sandbox reads captures, so `sandbox` is a mistake,
 * named. The image without brand discovery, whose token secret and margin a
 * sandbox reports with (and whose journeys' project it runs in): named too.
 */
function brandCaptureConfigOf(
  value: ParsedEnvironment,
  brandDiscovery: BrandDiscoveryConfig | undefined,
): BrandCaptureConfig {
  const path = value.BRAND_CAPTURE_PATH;
  const image = value.BRAND_CAPTURE_IMAGE;
  if (image === undefined) {
    if (path === 'sandbox')
      throw new ConfigurationError(
        'BRAND_CAPTURE_PATH is sandbox, so BRAND_CAPTURE_IMAGE must be set too',
      );
    return { path };
  }
  if (brandDiscovery === undefined)
    throw new ConfigurationError(
      "BRAND_CAPTURE_IMAGE is set, so BRAND_DISCOVERY_IMAGE and BRAND_DISCOVERY_TOKEN_SECRET must be set too (captures report with brand discovery's token secret, in the agent journeys' Vercel project)",
    );
  return {
    path,
    sandbox: {
      image,
      tokenSecret: brandDiscovery.tokenSecret,
      marginSeconds: brandDiscovery.marginSeconds,
    },
  };
}

/** Where Agentrail sends the journey events of its own agent traffic. */
export interface JourneyRecorderConfig {
  /** The collector's origin: this API process's own address. */
  endpoint: string;
  /** A server source's secret, in Agentrail's own workspace. */
  secret: string;
  /** That workspace's hash key, which every address and principal is hashed with. */
  hashKey: string;
  /** What Agentrail's own servers send to prove a call is not to be recorded. */
  firstPartySecret: string;
  /** Explicit startup opt-in; always retains canonical recording. */
  shadow?: JourneyShadowConfig;
}

const JOURNEY_RECORDER_KEYS = [
  'JOURNEY_RECORDER_SECRET',
  'JOURNEY_RECORDER_HASH_KEY',
  'JOURNEY_FIRST_PARTY_SECRET',
] as const;

export interface JourneyShadowConfig {
  endpoint: string;
  secret: string;
  hashKey: string;
  /** Minimum spacing between admitted starts, with at most one in flight per process. */
  intervalMs: number;
}

function journeyShadowConfigOf(
  value: ParsedEnvironment,
  canonical: JourneyRecorderConfig | undefined,
): JourneyShadowConfig | undefined {
  if (!value.JOURNEY_SHADOW_ENABLED) return undefined;
  if (canonical === undefined)
    throw new ConfigurationError(
      'JOURNEY_SHADOW_ENABLED requires canonical journey recording',
    );
  if (value.APP_ENV !== 'dev' && value.APP_ENV !== 'prod')
    throw new ConfigurationError(
      'JOURNEY_SHADOW_ENABLED requires APP_ENV=dev or prod with Sentry configured',
    );
  const secret = value.JOURNEY_SHADOW_SECRET;
  const hashKey = value.JOURNEY_SHADOW_HASH_KEY;
  if (secret === undefined || !secret.startsWith('ajs_'))
    throw new ConfigurationError(
      'JOURNEY_SHADOW_SECRET must name a node source',
    );
  if (hashKey === undefined || hashKey.length === 0)
    throw new ConfigurationError('JOURNEY_SHADOW_HASH_KEY must be set');
  if (secret === canonical.secret || hashKey === canonical.hashKey)
    throw new ConfigurationError(
      'JOURNEY_SHADOW_SECRET and JOURNEY_SHADOW_HASH_KEY must use separate capture credentials',
    );
  return {
    endpoint: new URL('/ingest/otlp', canonical.endpoint).href,
    secret,
    hashKey,
    intervalMs: value.JOURNEY_SHADOW_INTERVAL_MS,
  };
}

/** The listen addresses that take every interface, the loopback one among them. */
const ANY_ADDRESS = new Set(['0.0.0.0', '::']);

/**
 * This process's own origin, as a client on the same host reaches it. The
 * recorder sends here and never to the public address: behind the load
 * balancer, a deploy's new task would reach the old one, whose collector
 * refuses each field the new release added to the event.
 */
function ownOrigin(host: string, port: number): string {
  const address = ANY_ADDRESS.has(host) ? '127.0.0.1' : host;
  const literal = address.includes(':') ? `[${address}]` : address;
  return new URL(`http://${literal}:${port}`).toString();
}

/** None set: the recorder is off. Some: a mistake, named. */
function journeyRecorderConfigOf(
  value: ParsedEnvironment,
): JourneyRecorderConfig | undefined {
  const set = JOURNEY_RECORDER_KEYS.filter((key) => value[key] !== undefined);
  if (set.length === 0) return undefined;
  const {
    JOURNEY_RECORDER_SECRET: secret,
    JOURNEY_RECORDER_HASH_KEY: hashKey,
    JOURNEY_FIRST_PARTY_SECRET: firstPartySecret,
  } = value;
  if (
    secret === undefined ||
    hashKey === undefined ||
    firstPartySecret === undefined
  ) {
    const missing = JOURNEY_RECORDER_KEYS.filter(
      (key) => value[key] === undefined,
    );
    throw new ConfigurationError(
      `The journey recorder is configured by ${set.join(', ')}, so ${missing.join(', ')} must be set too`,
    );
  }
  return {
    endpoint: ownOrigin(value.HOST, value.PORT),
    secret,
    hashKey,
    firstPartySecret,
  };
}

const SLACK_KEYS = [
  'SLACK_CLIENT_ID',
  'SLACK_CLIENT_SECRET',
  'SLACK_SIGNING_SECRET',
] as const;
const LINEAR_KEYS = [
  'LINEAR_CLIENT_ID',
  'LINEAR_CLIENT_SECRET',
  'LINEAR_WEBHOOK_SECRET',
] as const;
const GITHUB_KEYS = [
  'GITHUB_APP_ID',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_WEBHOOK_SECRET',
] as const;

/** Every vendor key, for the deployed check on the token key. */
const INTEGRATION_VENDOR_KEYS = [
  ...SLACK_KEYS,
  ...LINEAR_KEYS,
  ...GITHUB_KEYS,
] as const;

type IntegrationVendorKey = (typeof INTEGRATION_VENDOR_KEYS)[number];

/**
 * SDK setup's switch. Setup lists, reads and writes repositories through the
 * GitHub App, so the switch on needs the app's settings: without them every
 * page would fail at an Admin's first click, far from the setting.
 */
function sdkSetupSwitchOf(
  value: ParsedEnvironment,
  integrations: IntegrationsConfig,
): SdkSetupSwitch {
  if (value.SDK_SETUP_ENABLED && integrations.github === undefined)
    throw new ConfigurationError(
      'SDK_SETUP_ENABLED is on, so the GitHub App settings (GITHUB_APP_*) must be set too',
    );
  // Every setup attempt's instructions, a claim's and the Local Runner's,
  // point the SDKs at this API's own origin.
  if (value.SDK_SETUP_ENABLED && value.API_PUBLIC_URL === undefined)
    throw new ConfigurationError(
      "SDK_SETUP_ENABLED is on, so API_PUBLIC_URL, where a setup attempt's instructions point the SDKs, must be set too",
    );
  return {
    enabled: value.SDK_SETUP_ENABLED,
    organizationIds:
      value.SDK_SETUP_ORG_IDS === undefined
        ? null
        : parseSdkSetupOrganizationIds(value.SDK_SETUP_ORG_IDS),
  };
}

function sdkSetupAttemptsOf(
  value: ParsedEnvironment,
): NonNullable<ApiConfig['sdkSetupAttempts']> {
  const batch = sdkSetupBatchSetting(value);
  const useLocalSecret = value.APP_ENV === 'local' || value.APP_ENV === 'test';
  const runnerSecret =
    value.SDK_SETUP_RUNNER_SECRET ??
    (useLocalSecret ? LOCAL_SDK_SETUP_RUNNER_SECRET : undefined);
  return {
    caps: {
      runningPerWorkspace: value.SDK_SETUP_RUNNING_PER_WORKSPACE,
      attemptsPerDay: value.SDK_SETUP_ATTEMPTS_PER_DAY,
    },
    ...(batch ? { batch } : {}),
    ...(runnerSecret === undefined ? {} : { runnerSecret }),
  };
}

/**
 * One vendor's keys: none set, the vendor is off; all set, their values;
 * some, a mistake, named. A half-set vendor would fail at an Admin's first
 * click, far from the setting that caused it.
 */
function vendorKeysOf<const Keys extends readonly IntegrationVendorKey[]>(
  value: ParsedEnvironment,
  vendor: string,
  keys: Keys,
): Record<Keys[number], string> | undefined {
  const set = keys.filter((key) => value[key] !== undefined);
  if (set.length === 0) return undefined;
  const missing = keys.filter((key) => value[key] === undefined);
  if (missing.length > 0) {
    throw new ConfigurationError(
      `${vendor} is configured by ${set.join(', ')}, so ${missing.join(', ')} must be set too`,
    );
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]])) as Record<
    Keys[number],
    string
  >;
}

/**
 * Always produced: the Integrations page lists connections and says which
 * vendors this environment offers even when none is configured. A vendor
 * needs the web app's address to send people back to.
 */
function integrationsConfigOf(value: ParsedEnvironment): IntegrationsConfig {
  const slack = vendorKeysOf(value, 'Slack', SLACK_KEYS);
  const linear = vendorKeysOf(value, 'Linear', LINEAR_KEYS);
  const github = vendorKeysOf(value, 'GitHub', GITHUB_KEYS);
  if ((slack || linear || github) && value.WEB_APP_URL === undefined) {
    throw new ConfigurationError(
      'Integrations send people back to the web app, so WEB_APP_URL must be set',
    );
  }
  return {
    tokenKey: Buffer.from(value.INTEGRATION_TOKEN_KEY, 'base64'),
    ...(value.WEB_APP_URL === undefined
      ? {}
      : { webAppUrl: value.WEB_APP_URL }),
    requestTimeoutMs: INTEGRATION_REQUEST_TIMEOUT_MS,
    ...(slack
      ? {
          slack: {
            clientId: slack.SLACK_CLIENT_ID,
            clientSecret: slack.SLACK_CLIENT_SECRET,
            signingSecret: slack.SLACK_SIGNING_SECRET,
          },
        }
      : {}),
    ...(linear
      ? {
          linear: {
            clientId: linear.LINEAR_CLIENT_ID,
            clientSecret: linear.LINEAR_CLIENT_SECRET,
            webhookSecret: linear.LINEAR_WEBHOOK_SECRET,
          },
        }
      : {}),
    ...(github
      ? {
          github: {
            appId: github.GITHUB_APP_ID,
            slug: github.GITHUB_APP_SLUG,
            privateKey: github.GITHUB_APP_PRIVATE_KEY,
            clientId: github.GITHUB_APP_CLIENT_ID,
            clientSecret: github.GITHUB_APP_CLIENT_SECRET,
            webhookSecret: github.GITHUB_APP_WEBHOOK_SECRET,
          },
        }
      : {}),
  };
}

/**
 * Each value in a deployed environment's API secret that its own field in
 * `environmentSchema` refuses, as the message the task would stop with. The
 * deploy runs this before ECS rolls the service, so a bad value fails the
 * deploy in seconds instead of in a task that never starts.
 *
 * Field by field, not `loadConfig`: the secret is only part of the task's
 * environment (APP_ENV, the buckets and the URLs come from the task
 * definition), so the rules that join several keys are still checked at
 * boot. Keys the schema does not read are skipped, as the API skips them;
 * a deployment adds the fields of its own schema (`deploymentFields`). The
 * messages name the key and never the value.
 */
export function secretValueErrors(
  secret: Environment,
  requiredKeys: readonly string[] = [],
  deploymentFields: Readonly<Record<string, z.ZodType>> = {},
): ConfigurationError[] {
  const fields: Partial<Record<string, z.ZodType>> = {
    ...environmentSchema.shape,
    ...deploymentFields,
  };
  const missing = requiredKeys
    .filter((key) => !secret[key]?.trim())
    .map((key) => new ConfigurationError(`${key} is required`));
  return missing.concat(
    Object.keys(secret).flatMap((key) => {
      const parsed = fields[key]?.safeParse(secret[key]);
      if (parsed === undefined || parsed.success) return [];
      // The first issue, as `loadConfig` reports it.
      return parsed.error.issues
        .slice(0, 1)
        .map((issue) => configurationError(secret, { ...issue, path: [key] }));
    }),
  );
}

/** How a deployment that extends Core asks Core to read its environment. */
export interface LoadConfigOptions {
  /** Roles for which this deployment supplies route plans. */
  readonly roles?: readonly ArgusRole[];
  /**
   * The sign-in an unset `AUTH_PROVIDER` means outside self-hosted: a
   * deployment that supplies an external sign-in names it, and reads and
   * checks that sign-in's settings itself.
   */
  readonly defaultAuthProvider?: AuthProvider;
}

/** The first schema issue, as a `ConfigurationError` naming its key. */
export function configurationErrorOf(
  environment: Environment,
  issues: readonly z.core.$ZodIssue[],
): ConfigurationError {
  return configurationError(
    environment,
    issues[0] ?? { code: 'custom', message: 'Invalid configuration', path: [] },
  );
}

/**
 * Core's settings, from Core's keys alone: a deployment's own keys are
 * neither read nor required here, so Core starts with none of them set.
 */
export function loadConfig(
  environment: Environment,
  options: LoadConfigOptions = {},
): ApiConfig {
  const schema = options.roles
    ? environmentSchema.extend({ AGENTRAIL_ROLE: roleSchema(options.roles) })
    : environmentSchema;
  const parsed = schema.safeParse(environment);
  if (!parsed.success) {
    throw configurationErrorOf(environment, parsed.error.issues);
  }

  const value = parsed.data;
  const authProvider = authProviderOf(value, options.defaultAuthProvider);
  validateInngestConfig(value);
  validateDeployedConfig(value, environment);
  validateLocalAuthConfig(value, authProvider);
  validateSetupProviderConfig(value);
  const localAuth = localAuthConfigOf(value, authProvider);
  const brandResearch = brandResearchConfigOf(value);
  const setupGeneration = setupGenerationConfigOf(value);
  const askAgentrail = askAgentrailConfigOf(value);
  // Every source, gathered after all of them have reported, so no key that
  // fell back is left unnamed on stderr.
  const configurationDiagnostics = [
    ...providerNameDiagnostics(environment),
    ...outOfRangeTunables(environment, simulationTunables),
    ...outOfRangeTunables(environment, journeyShadowTunables),
    ...outOfRangeTunables(environment, journeyLinkingTunables),
    ...outOfRangeTunables(environment, sdkSetupTunables),
    // A secret shared with another deployable is the one default here that is
    // genuinely not safe: every deployment that leaves it unset shares it with
    // every other, so a token minted anywhere verifies everywhere and anything
    // that can reach the internal routes can claim work.
    //
    // Reported whenever the configured value did not take effect, not merely
    // when the key is absent. `.catch()` fires on ANY parse failure, so
    // `SIMULATION_RUNNER_SECRET=""` -- the ordinary result of a wrong secret
    // reference -- was replaced by the published constant with nothing said at
    // all. Measured: `""` and a short value both fell back silently.
    ...fellBackToADefault(environment, value, [
      'SIMULATION_RUN_TOKEN_SECRET',
      'SIMULATION_RUNNER_SECRET',
      'SIMULATION_GATEWAY_BASE_URL',
    ]),
    // Locally an unset readiness secret is the published one, and an unset
    // admin secret turns the admin routes off; a set value that did not parse
    // is named rather than ignored in silence.
    ...unparsedOptionalSecrets(environment, value),
    ...integrationKeyDiagnostics(environment, value),
    ...(environment.JOURNEY_SESSION_SOURCE_ENABLED !== undefined &&
    !z.stringbool().safeParse(environment.JOURNEY_SESSION_SOURCE_ENABLED)
      .success
      ? ['JOURNEY_SESSION_SOURCE_ENABLED']
      : []),
    ...(environment.JOURNEY_SHADOW_ENABLED !== undefined &&
    !z.stringbool().safeParse(environment.JOURNEY_SHADOW_ENABLED).success
      ? ['JOURNEY_SHADOW_ENABLED']
      : []),
    ...(environment.SDK_SETUP_ENABLED !== undefined &&
    !z.stringbool().safeParse(environment.SDK_SETUP_ENABLED).success
      ? ['SDK_SETUP_ENABLED']
      : []),
  ];
  const readiness = readinessConfigOf(value);
  const feedback = feedbackConfigOf(value);
  const agentJourneys = agentJourneysConfigOf(value);
  const brandDiscovery = brandDiscoveryConfigOf(value, agentJourneys);
  const brandCapture = brandCaptureConfigOf(value, brandDiscovery);
  const journeyRecorder = journeyRecorderConfigOf(value);
  const journeyShadow = journeyShadowConfigOf(value, journeyRecorder);
  const integrations = integrationsConfigOf(value);
  const sdkSetup = sdkSetupSwitchOf(value, integrations);

  return {
    appEnv: value.APP_ENV,
    role: value.AGENTRAIL_ROLE ?? ARGUS_ROLE_DEFAULT,
    rawLinkCapacity: value.RAW_LINK_CAPACITY,
    journeyLinking: {
      maxCallsPerRun: value.JOURNEY_LINKING_MAX_CALLS_PER_RUN,
      targetEventsPerRun: value.JOURNEY_LINKING_TARGET_EVENTS_PER_RUN,
    },
    writeSessionSource: value.JOURNEY_SESSION_SOURCE_ENABLED,
    host: value.HOST,
    port: value.PORT,
    corsAllowedOrigins: value.CORS_ALLOWED_ORIGINS,
    ...(value.CLOUDFRONT_ORIGIN_SECRET !== undefined
      ? { cloudFrontOriginSecret: value.CLOUDFRONT_ORIGIN_SECRET }
      : {}),
    inngest: inngestConfigOf(value),
    ...(localAuth ? { localAuth } : {}),
    database: {
      connectionString: value.DATABASE_URL,
      maxConnections: value.DATABASE_POOL_MAX,
      connectionTimeoutMs: value.DATABASE_CONNECTION_TIMEOUT_MS,
      idleTimeoutMs: value.DATABASE_IDLE_TIMEOUT_MS,
    },
    simulations: {
      batch: simulationBatchSetting(value),
      timeBudgetSeconds: value.SIMULATION_TIME_BUDGET_SECONDS,
      leaseSeconds: value.SIMULATION_LEASE_SECONDS,
      maxAttempts: value.SIMULATION_MAX_ATTEMPTS,
      runTokenSecret: value.SIMULATION_RUN_TOKEN_SECRET,
      runnerSecret: value.SIMULATION_RUNNER_SECRET,
      ...(value.SIMULATION_RUNNER_HOST
        ? { runnerHost: value.SIMULATION_RUNNER_HOST }
        : {}),
      testCredentialKey: Buffer.from(value.INTEGRATION_TOKEN_KEY, 'base64'),
      // Not normalised here. `simulationRunTokenBaseUrl` strips a trailing
      // slash as it builds the URL, and it is the one authority for that
      // shape -- the gateway parses what it produces. A second strip on the
      // way in is a second place for the shape to be decided.
      gatewayBaseUrl: value.SIMULATION_GATEWAY_BASE_URL,
      recordRoot: value.SIMULATION_RECORD_ROOT,
      recordStorageProfile: value.SIMULATION_RECORD_STORAGE_PROFILE,
      ...(value.JOURNEY_RUN_TRUTH_PAIRINGS
        ? { journeyRunTruthPairings: value.JOURNEY_RUN_TRUTH_PAIRINGS }
        : {}),
      ...(value.SIMULATION_RECORD_BUCKET === undefined
        ? {}
        : { recordBucket: value.SIMULATION_RECORD_BUCKET }),
      ...(value.SIMULATION_RECORD_REGION === undefined
        ? {}
        : { recordRegion: value.SIMULATION_RECORD_REGION }),
      ...(value.API_PUBLIC_URL === undefined
        ? {}
        : { publicUrl: value.API_PUBLIC_URL }),
    },
    ...(readiness ? { readiness } : {}),
    judgingBenchmark: judgingBenchmarkStorageOf(value),
    ...(feedback ? { feedback } : {}),
    inviteCodeRequired: value.INVITE_CODE_REQUIRED,
    ...(value.JOURNEYS_DIAGNOSTIC_COLUMN
      ? { journeysDiagnosticColumn: true }
      : {}),
    agentToolPayloads: {
      root: value.AGENT_TOOL_PAYLOADS_ROOT,
      ...(value.AGENT_TOOL_PAYLOADS_BUCKET === undefined
        ? {}
        : { bucket: value.AGENT_TOOL_PAYLOADS_BUCKET }),
      ...(value.AGENT_TOOL_PAYLOADS_REGION === undefined
        ? {}
        : { region: value.AGENT_TOOL_PAYLOADS_REGION }),
    },
    brandResearch,
    ...(setupGeneration ? { setupGeneration } : {}),
    ...(askAgentrail ? { askAgentrail } : {}),
    judging: judgingConfigOf(value),
    simulationPersona: simulationPersonaConfigOf(value),
    ...(agentJourneys ? { agentJourneys } : {}),
    ...(brandDiscovery ? { brandDiscovery } : {}),
    brandCapture,
    ...(journeyRecorder
      ? {
          journeyRecorder: {
            ...journeyRecorder,
            ...(journeyShadow ? { shadow: journeyShadow } : {}),
          },
        }
      : {}),
    integrations,
    sdkSetup,
    ...(value.API_PUBLIC_URL === undefined
      ? {}
      : { publicUrl: value.API_PUBLIC_URL }),
    sdkSetupAttempts: sdkSetupAttemptsOf(value),
    ...(configurationDiagnostics.length > 0
      ? { configurationDiagnostics }
      : {}),
    ...(value.GIT_COMMIT_SHA ? { gitCommitSha: value.GIT_COMMIT_SHA } : {}),
  };
}
