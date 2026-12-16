import type { DatabaseRuntime } from '@agentrail/db';
import {
  READINESS_WORKER_LOCAL_SECRET,
  SDK_SETUP_RUNNER_LOCAL_SECRET,
  SIMULATION_RUN_TOKEN_LOCAL_SECRET,
  SIMULATION_RUNNER_LOCAL_SECRET,
} from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import {
  INTEGRATION_TOKEN_LOCAL_KEY,
  LOCAL_SESSION_SECRET,
  loadConfig,
} from '../src/plugins/config.js';
import { buildApp } from '../src/app.js';
import { reportConfigurationDiagnostics } from '../src/server.js';

const requiredEnvironment = {
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://argus:argus@localhost:5432/argus',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000,https://app.example.com',
  DATABASE_POOL_MAX: '5',
  DATABASE_CONNECTION_TIMEOUT_MS: '5000',
  DATABASE_IDLE_TIMEOUT_MS: '30000',
  SIMULATION_RUN_TOKEN_SECRET: 'a-secret-long-enough-for-an-hmac-0123456789',
  SIMULATION_RUNNER_SECRET: 'another-secret-long-enough-for-an-hmac-0123',
  SIMULATION_GATEWAY_BASE_URL: 'http://gateway.test:3002',
};
const gitCommitSha = '0123456789abcdef0123456789abcdef01234567';
const requiredExternalAuthEnvironment = {
  WORKOS_API_KEY: 'sk_test_example',
  WORKOS_CLIENT_ID: 'client_01EXAMPLE',
  WORKOS_ISSUER: 'https://example.authkit.test/',
  WORKOS_WEBHOOK_SECRET: 'whsec_example',
};
const requiredSetupProviderEnvironment = {
  ANTHROPIC_API_KEY: 'generation-key',
};

describe('loadConfig', () => {
  it.each([
    ['SIMULATION_MAX_ATTEMPTS', '1', 1, false],
    ['SIMULATION_MAX_ATTEMPTS', '10', 10, false],
    ['SIMULATION_MAX_ATTEMPTS', '0', 3, true],
    ['SIMULATION_MAX_ATTEMPTS', '11', 3, true],
    ['SIMULATION_MAX_ATTEMPTS', 'three', 3, true],
    ['JOURNEY_LINKING_MAX_CALLS_PER_RUN', '50000', 50_000, false],
    ['JOURNEY_LINKING_MAX_CALLS_PER_RUN', '50001', 10_000, true],
    ['JOURNEY_LINKING_TARGET_EVENTS_PER_RUN', '1', 1, false],
    ['JOURNEY_LINKING_TARGET_EVENTS_PER_RUN', '10000', 10_000, false],
    ['JOURNEY_LINKING_TARGET_EVENTS_PER_RUN', '10001', 10_000, true],
    ['SDK_SETUP_RUNNING_PER_WORKSPACE', '3', 3, false],
    ['SDK_SETUP_RUNNING_PER_WORKSPACE', '51', 5, true],
    ['SDK_SETUP_ATTEMPTS_PER_DAY', '40', 40, false],
    ['SDK_SETUP_ATTEMPTS_PER_DAY', '0', 20, true],
  ] as const)(
    'falls back to the default for %s=%s and names the key when it does',
    (key, value, expected, warned) => {
      const configured = loadConfig({ ...requiredEnvironment, [key]: value });
      const read = {
        SIMULATION_MAX_ATTEMPTS: configured.simulations?.maxAttempts,
        JOURNEY_LINKING_MAX_CALLS_PER_RUN:
          configured.journeyLinking?.maxCallsPerRun,
        JOURNEY_LINKING_TARGET_EVENTS_PER_RUN:
          configured.journeyLinking?.targetEventsPerRun,
        SDK_SETUP_RUNNING_PER_WORKSPACE:
          configured.sdkSetupAttempts?.caps.runningPerWorkspace,
        SDK_SETUP_ATTEMPTS_PER_DAY:
          configured.sdkSetupAttempts?.caps.attemptsPerDay,
      };
      expect(read[key]).toBe(expected);
      expect(configured.configurationDiagnostics?.includes(key) ?? false).toBe(
        warned,
      );
    },
  );

  // Fails if someone flips a default that turns on deletion, an outside
  // store, a paid or customer-facing feature, or drops a required setting on
  // the floor: these are the defaults whose change alters what an
  // environment does without anyone setting a variable.
  it('parses required test settings and safe defaults', () => {
    expect(loadConfig(requiredEnvironment)).toMatchObject({
      appEnv: 'test',
      // Every role in one process.
      role: 'all',
      corsAllowedOrigins: ['http://localhost:3000', 'https://app.example.com'],
      database: {
        connectionString: 'postgresql://argus:argus@localhost:5432/argus',
      },
      inngest: { isDev: false },
      // SDK setup is off until an environment turns it on.
      sdkSetup: { enabled: false, organizationIds: null },
      // Sign-up as it was: creating an organization asks for no code.
      inviteCodeRequired: false,
    });
  });

  // Fails if someone puts a hosted product's key back into Core's schema:
  // each value here would stop Core, or turn a hosted feature on, were it
  // read. Core reads none of them, so a self-hosted environment that happens
  // to carry one starts exactly as without it.
  it("neither reads nor checks a hosted deployment's keys", () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      WORKOS_ISSUER: 'http://not-https.example.com',
      WORKOS_API_KEY: '',
      RAW_CLICKHOUSE_URL: 'not a url',
      RAW_QUEUE_URL: 'https://sqs.example.com/1/raw',
      HOSTING_GCP_PROJECT_ID: 'half-set',
      ACTOR_TRUST_SECRET: 'short',
      STRIPE_SECRET_KEY: 'sk_test_example',
      ADMIN_API_SECRET: 'a'.repeat(32),
      AZURE_OPENAI_BASE_URL: 'https://example.openai.azure.test/openai/v1/',
      AZURE_OPENAI_API_KEY: 'azure-key',
      SENTRY_DSN: 'https://public@example.ingest.sentry.test/1',
    });
    for (const field of [
      'externalAuth',
      'rawClickHouse',
      'rawQueue',
      'hosting',
      'actorTrustSecret',
      'stripe',
      'admin',
      'sentryDsn',
    ] as const)
      expect(configured[field]).toBeUndefined();
    expect(configured.judging?.providers).not.toHaveProperty(
      'azureOpenAiBaseUrl',
    );
  });

  // Fails if someone makes a developer machine without a hosted sign-in
  // fall back to WorkOS: Core would start with no way to sign in.
  it("signs in with Core's own sign-in on a developer machine by default", () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      APP_ENV: 'local',
      INNGEST_DEV: '1',
      SMTP_HOST: 'localhost',
      SMTP_FROM: 'Agentrail <no-reply@example.com>',
      WEB_APP_URL: 'http://localhost:3000',
    });
    expect(configured.localAuth).toMatchObject({
      webAppUrl: 'http://localhost:3000',
      cookiePolicy: 'loopback_http',
    });
    expect(configured.externalAuth).toBeUndefined();
  });

  // or reads it from a setting only simulations have: every setup
  // attempt's instructions, a claim's and the Local Runner's, point the SDKs
  // at it, and without it a claim fails after taking work (W6-N7).
  it('needs API_PUBLIC_URL with the setup switch on, and keeps it at the top', () => {
    const github = {
      WEB_APP_URL: 'https://app.example.com',
      GITHUB_APP_ID: '123456',
      GITHUB_APP_SLUG: 'agentrail-test',
      GITHUB_APP_PRIVATE_KEY:
        '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----',
      GITHUB_APP_CLIENT_ID: 'Iv1.example',
      GITHUB_APP_CLIENT_SECRET: 'client-secret',
      GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
      SDK_SETUP_ENABLED: 'true',
    };
    expect(() => loadConfig({ ...requiredEnvironment, ...github })).toThrow(
      'SDK_SETUP_ENABLED is on, so API_PUBLIC_URL',
    );
    const on = loadConfig({
      ...requiredEnvironment,
      ...github,
      API_PUBLIC_URL: 'https://api.example.com',
    });
    expect(on.sdkSetup?.enabled).toBe(true);
    expect(on.publicUrl).toBe('https://api.example.com/');
  });

  // Fails if someone gives the setup pool the simulation runners' secret
  // locally, so the two pools' stamps would be interchangeable, or lets a
  // short value through as if it were set.
  it('gives the setup pool a secret of its own, the published one locally', () => {
    const local = loadConfig(requiredEnvironment);
    expect(local.sdkSetupAttempts?.runnerSecret).toBe(
      'argus-local-development-sdk-setup-runner-secret',
    );
    expect(local.sdkSetupAttempts?.runnerSecret).not.toBe(
      local.simulations?.runnerSecret,
    );
    expect(
      loadConfig({
        ...requiredEnvironment,
        SDK_SETUP_RUNNER_SECRET: 'a-setup-pool-secret-long-enough-0123456789',
      }).sdkSetupAttempts?.runnerSecret,
    ).toBe('a-setup-pool-secret-long-enough-0123456789');
    expect(
      loadConfig({ ...requiredEnvironment, SDK_SETUP_RUNNER_SECRET: 'short' })
        .configurationDiagnostics,
    ).toContain('SDK_SETUP_RUNNER_SECRET');
  });

  // Fails if someone requires the setup pool's settings, so the API cannot
  // start where the runner stack has not published a setup pool (prod, until
  // its rollout step), or reads a pool from part of them.
  it("reads the setup pool's Batch queue only when all of it is set", () => {
    const pool = {
      SDK_SETUP_BATCH_QUEUE: 'argus-dev-sdk-setup',
      SDK_SETUP_BATCH_JOB_DEFINITION: 'argus-dev-sdk-setup-runner',
      SDK_SETUP_BATCH_CAPACITY: '4',
      SIMULATION_RECORD_REGION: 'us-east-1',
    };

    expect(loadConfig(requiredEnvironment).sdkSetupAttempts?.batch).toBe(
      undefined,
    );
    expect(
      loadConfig({ ...requiredEnvironment, ...pool }).sdkSetupAttempts?.batch,
    ).toEqual({
      jobQueue: 'argus-dev-sdk-setup',
      jobDefinition: 'argus-dev-sdk-setup-runner',
      capacity: 4,
      region: 'us-east-1',
    });
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        SDK_SETUP_BATCH_QUEUE: pool.SDK_SETUP_BATCH_QUEUE,
        SIMULATION_RECORD_REGION: pool.SIMULATION_RECORD_REGION,
      }),
    ).toThrow(/SDK setup pool requires/);
  });

  // Fails if someone reads the setting with a boolean coercion, which turns
  // the string "false" into true and closes sign-up, or lets a misspelling
  // through as either.
  it('reads INVITE_CODE_REQUIRED as true or false, and stops on anything else', () => {
    const required = (value: string) =>
      loadConfig({ ...requiredEnvironment, INVITE_CODE_REQUIRED: value })
        .inviteCodeRequired;
    expect(required('true')).toBe(true);
    expect(required('false')).toBe(false);
    expect(() => required('yes')).toThrow('INVITE_CODE_REQUIRED');
  });

  /**
   * Every other default in this file is safe because any value works. These
   * two are not: a signing secret left unset is shared with every other
   * deployment that also left it unset, so a token minted anywhere verifies
   * here and anything in the network can call the routes that hand out
   * prompts. Locally neither blocks startup -- a simulation setting has no
   * business stopping the authentication this process also serves -- so saying
   * so on stderr at every start is the whole of the local protection; a
   * deployed environment refuses to start without its own values.
   */
  it('names each shared secret and the gateway address when it fell back to a default', () => {
    const {
      SIMULATION_RUN_TOKEN_SECRET,
      SIMULATION_RUNNER_SECRET,
      ...withoutSecrets
    } = requiredEnvironment;
    expect(SIMULATION_RUN_TOKEN_SECRET).toBeDefined();
    expect(SIMULATION_RUNNER_SECRET).toBeDefined();
    const configured = loadConfig(withoutSecrets);

    expect(configured.configurationDiagnostics).toEqual([
      'SIMULATION_RUN_TOKEN_SECRET',
      'SIMULATION_RUNNER_SECRET',
    ]);
    const written: string[] = [];
    reportConfigurationDiagnostics(configured, (message) => {
      written.push(message);
    });
    expect(written).toEqual([
      'API configuration warning: SIMULATION_RUN_TOKEN_SECRET fell back to its default\n',
      'API configuration warning: SIMULATION_RUNNER_SECRET fell back to its default\n',
    ]);

    // Startup is unaffected, which is the point of warning rather than
    // refusing: the rest of the configuration is intact and runs can still be
    // handed out, they are simply signed with secrets everyone knows.
    expect(configured.simulations).toMatchObject({
      timeBudgetSeconds: 1800,
      gatewayBaseUrl: 'http://gateway.test:3002',
    });
    expect(configured.database.connectionString).toBe(
      requiredEnvironment.DATABASE_URL,
    );

    // And each is set on its own, so one being present never hides the other.
    expect(
      loadConfig({ ...withoutSecrets, SIMULATION_RUNNER_SECRET })
        .configurationDiagnostics,
    ).toEqual(['SIMULATION_RUN_TOKEN_SECRET']);
    expect(
      loadConfig({ ...withoutSecrets, SIMULATION_RUN_TOKEN_SECRET })
        .configurationDiagnostics,
    ).toEqual(['SIMULATION_RUNNER_SECRET']);

    // A key set to something unusable produces the same running system as a
    // key never set, so it gets the same line. This is the case that was
    // silent: `.catch()` fires on any parse failure, so an empty or too-short
    // value was replaced by the published constant with nothing said -- and
    // an empty value is the ordinary result of a wrong secret reference.
    for (const unusable of ['', 'too-short-to-sign-anything']) {
      const unusableSecret = loadConfig({
        ...requiredEnvironment,
        SIMULATION_RUNNER_SECRET: unusable,
      });

      expect(unusableSecret.configurationDiagnostics).toEqual([
        'SIMULATION_RUNNER_SECRET',
      ]);
      expect(unusableSecret.simulations?.runnerSecret).not.toBe(unusable);
    }

    // The gateway address is named the same way. Unset, every claimed run is
    // handed a developer machine's address, which resolves to nothing inside
    // a deployed runner's container. The default is the one the runner and
    // the gateway carry, so a developer machine needs nothing set and a
    // deployment is told it did not set it.
    const { SIMULATION_GATEWAY_BASE_URL, ...withoutGateway } =
      requiredEnvironment;
    expect(SIMULATION_GATEWAY_BASE_URL).toBeDefined();
    const gatewayFallback = loadConfig(withoutGateway);
    expect(gatewayFallback.configurationDiagnostics).toEqual([
      'SIMULATION_GATEWAY_BASE_URL',
    ]);
    expect(gatewayFallback.simulations?.gatewayBaseUrl).toBe(
      'http://host.docker.internal:3002',
    );
  });

  /**
   * The local default is published in this repository, so a deployed
   * environment that left either unset would authenticate the routes that
   * hand out prompt text and mint provider-spending tokens with a constant
   * anyone can read. A warning is the right answer on a laptop and the wrong
   * one there.
   */
  /**
   * A deployed service that does not say which role it runs would run all
   * of them, so Inngest's functions would run beside the load balancer's
   * capture traffic on every task of every service.
   */
  it('refuses to start deployed without a role, and runs every role locally', () => {
    const deployed = {
      ...requiredEnvironment,
      ...requiredExternalAuthEnvironment,
      ...requiredSetupProviderEnvironment,
      INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'),
      APP_ENV: 'prod',
      PORT: '3001',
      GIT_COMMIT_SHA: gitCommitSha,
      SENTRY_DSN: 'https://public@example.ingest.sentry.test/1',
      AGENTMAIL_API_KEY: 'agentmail-test-key',
      INNGEST_ENV: 'prod',
      INNGEST_EVENT_KEY: 'evt',
      INNGEST_SIGNING_KEY: 'signkey',
    };
    expect(() => loadConfig(deployed)).toThrow(
      'AGENTRAIL_ROLE is required in deployed environments',
    );
    for (const role of [
      'all',
      'web',
      'ingest',
      'ingest-worker',
      'worker',
    ] as const)
      expect(loadConfig({ ...deployed, AGENTRAIL_ROLE: role }).role).toBe(role);
    expect(() => loadConfig({ ...deployed, AGENTRAIL_ROLE: 'api' })).toThrow(
      'AGENTRAIL_ROLE',
    );
    expect(loadConfig(requiredEnvironment).role).toBe('all');
  });

  // Fails if someone lets a capacity that is not a positive integer through,
  // which Inngest would take as no limit or refuse at sync.
  it.each([
    [undefined, 4],
    ['1', 1],
    ['16', 16],
  ] as const)(
    'links RAW_LINK_CAPACITY=%s workspaces at once',
    (value, capacity) => {
      expect(
        loadConfig({
          ...requiredEnvironment,
          ...(value === undefined ? {} : { RAW_LINK_CAPACITY: value }),
        }).rawLinkCapacity,
      ).toBe(capacity);
    },
  );

  it.each(['0', '-1', '2.5', 'four'])(
    'refuses RAW_LINK_CAPACITY=%s',
    (value) => {
      expect(() =>
        loadConfig({ ...requiredEnvironment, RAW_LINK_CAPACITY: value }),
      ).toThrow('RAW_LINK_CAPACITY must be a positive integer');
    },
  );

  it('refuses to start deployed without the two shared secrets', () => {
    const deployed = {
      ...requiredEnvironment,
      ...requiredExternalAuthEnvironment,
      ...requiredSetupProviderEnvironment,
      // Not the published value: every deployed environment needs its own.
      INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'),
      APP_ENV: 'dev',
      AGENTRAIL_ROLE: 'all',
      PORT: '3001',
      GIT_COMMIT_SHA: gitCommitSha,
      SENTRY_DSN: 'https://public@example.ingest.sentry.test/1',
      AGENTMAIL_API_KEY: 'agentmail-test-key',
      INNGEST_ENV: 'dev',
      INNGEST_EVENT_KEY: 'evt',
      INNGEST_SIGNING_KEY: 'signkey',
    };

    for (const key of [
      'SIMULATION_RUN_TOKEN_SECRET',
      'SIMULATION_RUNNER_SECRET',
    ] as const) {
      const { [key]: removed, ...without } = deployed;
      expect(removed).toBeDefined();
      expect(() => loadConfig(without)).toThrow(key);
    }

    // With both set it starts, so the check is the absence and not the keys.
    // Readiness and the admin routes stay off until their own secrets are
    // set: neither is required.
    expect(loadConfig(deployed).readiness).toBeUndefined();
    expect(loadConfig(deployed).admin).toBeUndefined();
  });

  it('refuses the published development secrets in a deployed environment', () => {
    const deployed = {
      ...requiredEnvironment,
      ...requiredExternalAuthEnvironment,
      ...requiredSetupProviderEnvironment,
      APP_ENV: 'dev',
      PORT: '3001',
      GIT_COMMIT_SHA: gitCommitSha,
      SENTRY_DSN: 'https://public@example.ingest.sentry.test/1',
      AGENTMAIL_API_KEY: 'agentmail-test-key',
      INNGEST_ENV: 'dev',
      INNGEST_EVENT_KEY: 'evt',
      INNGEST_SIGNING_KEY: 'signkey',
    };

    for (const [key, published] of [
      [
        'SIMULATION_RUN_TOKEN_SECRET',
        'argus-local-development-run-token-secret',
      ],
      [
        'SIMULATION_RUNNER_SECRET',
        'argus-local-development-runner-secret-0000',
      ],
      [
        'READINESS_WORKER_SECRET',
        'argus-local-development-readiness-secret-00',
      ],
      [
        'SDK_SETUP_RUNNER_SECRET',
        'argus-local-development-sdk-setup-runner-secret',
      ],
    ] as const) {
      expect(() => loadConfig({ ...deployed, [key]: published })).toThrow(key);
    }
    // The two pools' secrets may not be one value deployed.
    expect(() =>
      loadConfig({
        ...deployed,
        INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'),
        AGENTRAIL_ROLE: 'web',
        SDK_SETUP_RUNNER_SECRET: requiredEnvironment.SIMULATION_RUNNER_SECRET,
      }),
    ).toThrow(
      'SDK_SETUP_RUNNER_SECRET must differ from SIMULATION_RUNNER_SECRET',
    );
    // The setup pool's secret is optional deployed: unset, its routes are
    // not served, rather than fall back to the published one or another.
    expect(
      loadConfig({
        ...deployed,
        INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'),
        AGENTRAIL_ROLE: 'web',
      }).sdkSetupAttempts?.runnerSecret,
    ).toBe(undefined);

    // Locally it is exactly what the runner and the API are meant to share.
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        SIMULATION_RUN_TOKEN_SECRET: 'argus-local-development-run-token-secret',
      }),
    ).not.toThrow();
  });

  it('configures each setup provider independently, with documented defaults', () => {
    const research = loadConfig({
      ...requiredEnvironment,
      PARALLEL_API_KEY: 'parallel-key',
      EXA_API_KEY: 'exa-key',
      CONTEXT_DEV_API_KEY: 'context-dev-key',
    });
    expect(research.brandResearch).toEqual({
      parallelApiKey: 'parallel-key',
      exaApiKey: 'exa-key',
      contextDevApiKey: 'context-dev-key',
      models: {
        siteReader: { provider: 'openai', id: 'gpt-6-luna' },
        jobLister: { provider: 'openai', id: 'gpt-6-luna' },
      },
      alternativesProcessor: 'pro',
    });
    // A value the setting does not know never stops the API: the default
    // stands. Fails if someone validates it without a fallback.
    expect(
      loadConfig({
        ...requiredEnvironment,
        BRAND_VAULT_ALTERNATIVES_PROCESSOR: 'ultra',
      }).brandResearch?.alternativesProcessor,
    ).toBe('pro');
    expect(research.setupGeneration).toBeUndefined();

    const generation = loadConfig({
      ...requiredEnvironment,
      ANTHROPIC_API_KEY: 'generation-key',
      SETUP_GENERATION_MAX_TOKENS: '32000',
    });
    expect(generation.setupGeneration).toEqual({
      apiKey: 'generation-key',
      model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
      askCheckModel: { provider: 'openai', id: 'gpt-6-luna' },
      maxTokens: 32_000,
    });
    expect(generation.brandResearch).toEqual({
      models: {
        siteReader: { provider: 'openai', id: 'gpt-6-luna' },
        jobLister: { provider: 'openai', id: 'gpt-6-luna' },
      },
      alternativesProcessor: 'pro',
    });
  });

  it('falls back to the default models, naming the keys it could not use', () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      ANTHROPIC_API_KEY: 'generation-key',
      SETUP_GENERATION_MODEL: 'claude opus five',
      SIMULATION_PERSONA_MODEL: 'gemma-4-26b-a4b-it',
    });
    expect(configured.setupGeneration?.model.id).toBe('claude-sonnet-5-5');
    expect(configured.simulationPersona?.model).toBe(
      '@cf/google/gemma-4-26b-a4b-it',
    );
    expect(configured.configurationDiagnostics).toEqual([
      'SETUP_GENERATION_MODEL',
      'SIMULATION_PERSONA_MODEL',
    ]);
  });

  // Feedback projects are served only where the feedback hostname is set,
  // and their public routes answer only on its host, port included.
  it.each([
    [undefined, undefined],
    [
      'https://feedback.example.com',
      {
        publicUrl: 'https://feedback.example.com',
        host: 'feedback.example.com',
      },
    ],
    [
      'http://localhost:3001/',
      { publicUrl: 'http://localhost:3001', host: 'localhost:3001' },
    ],
  ] as const)('reads FEEDBACK_PUBLIC_URL %s as %j', (value, feedback) => {
    expect(
      loadConfig({ ...requiredEnvironment, FEEDBACK_PUBLIC_URL: value })
        .feedback,
    ).toEqual(feedback);
  });

  it('refuses a FEEDBACK_PUBLIC_URL that is not an origin', () => {
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        FEEDBACK_PUBLIC_URL: 'https://feedback.example.com/p',
      }),
    ).toThrow("FEEDBACK_PUBLIC_URL must be the feedback hostname's origin");
  });

  // Fails if someone lets the API start with only some of agent journeys'
  // settings: a journey would start and fail on the one that is missing.
  // A half-set vendor would fail at an Admin's first click, far from the
  // setting that caused it; deployed, the published token key would let
  // anyone who reads this repository decrypt stored tokens.
  it('offers a vendor with all its keys, names a missing one, and refuses the published token key deployed', () => {
    const slack = {
      SLACK_CLIENT_ID: 'slack-client',
      SLACK_CLIENT_SECRET: 'slack-secret',
      SLACK_SIGNING_SECRET: 'slack-signing',
      WEB_APP_URL: 'https://app.example.com',
    };
    expect(
      loadConfig({ ...requiredEnvironment, ...slack }).integrations?.slack,
    ).toEqual({
      clientId: 'slack-client',
      clientSecret: 'slack-secret',
      signingSecret: 'slack-signing',
    });
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...slack,
        SLACK_SIGNING_SECRET: undefined,
      }),
    ).toThrow('so SLACK_SIGNING_SECRET must be set too');

    const deployed = {
      ...requiredEnvironment,
      ...requiredExternalAuthEnvironment,
      ...requiredSetupProviderEnvironment,
      ...slack,
      APP_ENV: 'dev',
      PORT: '3001',
      GIT_COMMIT_SHA: gitCommitSha,
      SENTRY_DSN: 'https://public@example.ingest.sentry.test/1',
      AGENTMAIL_API_KEY: 'agentmail-test-key',
      INNGEST_ENV: 'dev',
      INNGEST_EVENT_KEY: 'evt',
      INNGEST_SIGNING_KEY: 'signkey',
    };
    expect(() => loadConfig(deployed)).toThrow(
      'INTEGRATION_TOKEN_KEY is required',
    );
    expect(() =>
      loadConfig({
        ...deployed,
        INTEGRATION_TOKEN_KEY: INTEGRATION_TOKEN_LOCAL_KEY,
      }),
    ).toThrow('must not be the published development value');
    // With no vendor too: simulations' test credentials are encrypted under
    // it in every deployed environment, and prod switches every vendor off.
    const noVendor = Object.fromEntries(
      Object.entries(deployed).filter(([name]) => !name.startsWith('SLACK_')),
    );
    expect(() => loadConfig(noVendor)).toThrow(
      'INTEGRATION_TOKEN_KEY is required',
    );
  });

  it('turns agent journeys on with all their settings, off with none, and names what is missing', () => {
    const journeys = {
      AGENT_JOURNEYS_VERCEL_TOKEN: 'vercel-token',
      AGENT_JOURNEYS_VERCEL_TEAM_ID: 'team_agentrail',
      AGENT_JOURNEYS_VERCEL_PROJECT_ID: 'prj_journeys',
      AGENT_JOURNEYS_REPORT_SECRET: 'r'.repeat(64),
      API_PUBLIC_URL: 'https://api.example.com',
      ANTHROPIC_API_KEY: 'anthropic-key',
    };
    expect(
      loadConfig({ ...requiredEnvironment }).agentJourneys,
    ).toBeUndefined();
    expect(
      loadConfig({ ...requiredEnvironment, ...journeys }).agentJourneys,
    ).toEqual({
      vercel: {
        token: 'vercel-token',
        teamId: 'team_agentrail',
        projectId: 'prj_journeys',
      },
      reportSecret: 'r'.repeat(64),
      publicUrl: 'https://api.example.com/',
      anthropicApiKey: 'anthropic-key',
    });
    // Undefined is how an unset key reaches loadConfig.
    const partial = {
      ...journeys,
      AGENT_JOURNEYS_VERCEL_PROJECT_ID: undefined,
      API_PUBLIC_URL: undefined,
    };
    expect(() => loadConfig({ ...requiredEnvironment, ...partial })).toThrow(
      'so AGENT_JOURNEYS_VERCEL_PROJECT_ID, API_PUBLIC_URL must be set too',
    );
  });

  // Fails if someone lets one discovery key turn brand discovery on, or lets
  // it on without the journeys' Vercel project it runs in: the first
  // attempt would fail at start instead of the API naming the setting.
  it('turns brand discovery on with both its settings and the journeys’, and names what is missing', () => {
    const journeys = {
      AGENT_JOURNEYS_VERCEL_TOKEN: 'vercel-token',
      AGENT_JOURNEYS_VERCEL_TEAM_ID: 'team_agentrail',
      AGENT_JOURNEYS_VERCEL_PROJECT_ID: 'prj_journeys',
      AGENT_JOURNEYS_REPORT_SECRET: 'r'.repeat(64),
      API_PUBLIC_URL: 'https://api.example.com',
      ANTHROPIC_API_KEY: 'anthropic-key',
    };
    const discovery = {
      BRAND_DISCOVERY_IMAGE: 'discovery@sha256:46d255bb',
      BRAND_DISCOVERY_TOKEN_SECRET: 't'.repeat(64),
    };
    expect(
      loadConfig({ ...requiredEnvironment, ...journeys }).brandDiscovery,
    ).toBeUndefined();
    expect(
      loadConfig({ ...requiredEnvironment, ...journeys, ...discovery })
        .brandDiscovery,
    ).toMatchObject({
      image: 'discovery@sha256:46d255bb',
      marginSeconds: 300,
      routes: { attemptAgent: 'anthropic:claude-opus-5-5' },
    });
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...journeys,
        BRAND_DISCOVERY_IMAGE: 'discovery@sha256:46d255bb',
      }),
    ).toThrow('so BRAND_DISCOVERY_TOKEN_SECRET must be set too');
    expect(() => loadConfig({ ...requiredEnvironment, ...discovery })).toThrow(
      'Brand discovery runs in the agent journeys',
    );
  });

  // Fails if someone lets `sandbox` start without the collector image, or
  // the image without what a sandbox reports with: captures would stop
  // being read with no worker claiming them, instead of the API naming the
  // setting.
  it('reads captures in a sandbox only with the image and what it reports with, and names what is missing', () => {
    const journeys = {
      AGENT_JOURNEYS_VERCEL_TOKEN: 'vercel-token',
      AGENT_JOURNEYS_VERCEL_TEAM_ID: 'team_agentrail',
      AGENT_JOURNEYS_VERCEL_PROJECT_ID: 'prj_journeys',
      AGENT_JOURNEYS_REPORT_SECRET: 'r'.repeat(64),
      API_PUBLIC_URL: 'https://api.example.com',
      ANTHROPIC_API_KEY: 'anthropic-key',
    };
    const capture = {
      BRAND_CAPTURE_PATH: 'sandbox',
      BRAND_CAPTURE_IMAGE: 'collector@sha256:1c0ffee0',
      BRAND_DISCOVERY_IMAGE: 'discovery@sha256:46d255bb',
      BRAND_DISCOVERY_TOKEN_SECRET: 't'.repeat(64),
    };
    expect(
      loadConfig({ ...requiredEnvironment, ...journeys, ...capture })
        .brandCapture,
    ).toEqual({
      path: 'sandbox',
      sandbox: {
        image: 'collector@sha256:1c0ffee0',
        tokenSecret: 't'.repeat(64),
        marginSeconds: 300,
      },
    });
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...journeys,
        ...capture,
        BRAND_CAPTURE_IMAGE: undefined,
      }),
    ).toThrow('so BRAND_CAPTURE_IMAGE must be set too');
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...journeys,
        ...capture,
        BRAND_DISCOVERY_IMAGE: undefined,
        BRAND_DISCOVERY_TOKEN_SECRET: undefined,
      }),
    ).toThrow(
      'so BRAND_DISCOVERY_IMAGE and BRAND_DISCOVERY_TOKEN_SECRET must be set too',
    );
  });

  // Fails if someone lets one recorder key turn it on: it would start
  // sending with no secret, or hash nothing it sends; or lets the API start
  // with the recorder on and no first-party secret, or one short enough to
  // guess: Agentrail's own servers could not prove they are, or anyone could.
  // Fails if someone drops the setting on its way to the config: the join
  // would stop with nothing to say so.
  it('turns run truth on with its pairings and off without, and refuses a malformed setting', () => {
    const pairings = JSON.stringify([
      {
        runOrgId: '019a0000-0000-7000-8000-0000000000a1',
        runWorkspaceId: '019a0000-0000-7000-8000-0000000000b1',
        productKey: 'agentrail',
        captureOrgId: '019a0000-0000-7000-8000-0000000000a2',
        captureWorkspaceId: '019a0000-0000-7000-8000-0000000000b2',
        hosts: ['api.agentrail.co'],
        since: '2026-11-15T00:00:00Z',
      },
    ]);

    expect(
      loadConfig({ ...requiredEnvironment }).simulations
        ?.journeyRunTruthPairings,
    ).toBeUndefined();
    expect(
      loadConfig({
        ...requiredEnvironment,
        JOURNEY_RUN_TRUTH_PAIRINGS: pairings,
      }).simulations?.journeyRunTruthPairings,
    ).toHaveLength(1);
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        JOURNEY_RUN_TRUTH_PAIRINGS: 'not json',
      }),
    ).toThrow('JOURNEY_RUN_TRUTH_PAIRINGS');
  });

  it('requires explicit opt-in before writing session provenance', () => {
    expect(loadConfig(requiredEnvironment).writeSessionSource).toBe(false);
    expect(
      loadConfig({
        ...requiredEnvironment,
        JOURNEY_SESSION_SOURCE_ENABLED: 'true',
      }).writeSessionSource,
    ).toBe(true);
    const invalid = loadConfig({
      ...requiredEnvironment,
      JOURNEY_SESSION_SOURCE_ENABLED: 'typo',
    });
    expect(invalid.writeSessionSource).toBe(false);
    expect(invalid.configurationDiagnostics).toContain(
      'JOURNEY_SESSION_SOURCE_ENABLED',
    );
  });

  it('turns the journey recorder on with its secret, hash key and first-party secret, off with none, and names what is missing', () => {
    const firstPartySecret = 'f'.repeat(32);
    const recorder = {
      JOURNEY_RECORDER_SECRET: 'ajs_recorder-secret',
      JOURNEY_RECORDER_HASH_KEY: 'workspace-hash-key',
      JOURNEY_FIRST_PARTY_SECRET: firstPartySecret,
    };
    expect(
      loadConfig({ ...requiredEnvironment }).journeyRecorder,
    ).toBeUndefined();
    expect(
      loadConfig({ ...requiredEnvironment, ...recorder }).journeyRecorder,
    ).toEqual({
      endpoint: 'http://127.0.0.1:3001/',
      secret: 'ajs_recorder-secret',
      hashKey: 'workspace-hash-key',
      firstPartySecret,
    });
    // The secret alone: it would send every address and principal unhashed.
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...recorder,
        JOURNEY_RECORDER_HASH_KEY: undefined,
      }),
    ).toThrow('so JOURNEY_RECORDER_HASH_KEY must be set too');
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...recorder,
        JOURNEY_FIRST_PARTY_SECRET: undefined,
      }),
    ).toThrow('so JOURNEY_FIRST_PARTY_SECRET must be set too');
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        ...recorder,
        JOURNEY_FIRST_PARTY_SECRET: 'f'.repeat(31),
      }),
    ).toThrow('JOURNEY_FIRST_PARTY_SECRET');
  });

  it('enables shadow only with an explicit switch and separate capture credentials', () => {
    const environment = {
      ...requiredEnvironment,
      ...requiredExternalAuthEnvironment,
      ...requiredSetupProviderEnvironment,
      APP_ENV: 'dev',
      AGENTRAIL_ROLE: 'web',
      GIT_COMMIT_SHA: gitCommitSha,
      SENTRY_DSN: 'https://public@example.com/1',
      AGENTMAIL_API_KEY: 'test-agentmail',
      INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 9).toString('base64'),
      INNGEST_ENV: 'dev',
      INNGEST_EVENT_KEY: 'test-event',
      INNGEST_SIGNING_KEY: 'test-signing',
      JOURNEY_RECORDER_SECRET: 'ajs_canonical',
      JOURNEY_RECORDER_HASH_KEY: 'canonical-key',
      JOURNEY_FIRST_PARTY_SECRET: 'f'.repeat(32),
      JOURNEY_SHADOW_SECRET: 'ajs_shadow',
      JOURNEY_SHADOW_HASH_KEY: 'shadow-key',
      API_PUBLIC_URL: 'https://api.example.com',
    };
    expect(loadConfig(environment).journeyRecorder?.shadow).toBeUndefined();
    const enabled = { ...environment, JOURNEY_SHADOW_ENABLED: 'true' };
    expect(loadConfig(enabled).journeyRecorder?.shadow).toMatchObject({
      endpoint: 'http://127.0.0.1:3001/ingest/otlp',
      secret: 'ajs_shadow',
      hashKey: 'shadow-key',
    });
    for (const key of [
      'JOURNEY_SHADOW_SECRET',
      'JOURNEY_SHADOW_HASH_KEY',
    ] as const)
      expect(() => loadConfig({ ...enabled, [key]: undefined })).toThrow(key);
    expect(() =>
      loadConfig({ ...enabled, JOURNEY_SHADOW_SECRET: 'ajs_canonical' }),
    ).toThrow('separate');
    expect(() =>
      loadConfig({ ...enabled, JOURNEY_SHADOW_HASH_KEY: 'canonical-key' }),
    ).toThrow('separate');
    expect(() =>
      loadConfig({
        ...enabled,
        JOURNEY_RECORDER_SECRET: undefined,
        JOURNEY_RECORDER_HASH_KEY: undefined,
        JOURNEY_FIRST_PARTY_SECRET: undefined,
      }),
    ).toThrow('canonical');
    const invalidInterval = loadConfig({
      ...enabled,
      JOURNEY_SHADOW_INTERVAL_MS: '-1',
    });
    expect(invalidInterval.journeyRecorder?.shadow?.intervalMs).toBe(60_000);
    expect(invalidInterval.configurationDiagnostics).toContain(
      'JOURNEY_SHADOW_INTERVAL_MS',
    );
    const invalidSwitch = loadConfig({
      ...enabled,
      JOURNEY_SHADOW_ENABLED: 'not-a-boolean',
    });
    expect(invalidSwitch.journeyRecorder?.shadow).toBeUndefined();
    expect(invalidSwitch.configurationDiagnostics).toContain(
      'JOURNEY_SHADOW_ENABLED',
    );
  });

  // Fails if someone sends the recorder's events to API_PUBLIC_URL again:
  // during a deploy the load balancer hands some to the old task, whose
  // collector refuses every event field the new release added.
  it("sends the journey recorder's events to this process, never through the public address", () => {
    const recorder = {
      JOURNEY_RECORDER_SECRET: 'ajs_recorder-secret',
      JOURNEY_RECORDER_HASH_KEY: 'workspace-hash-key',
      JOURNEY_FIRST_PARTY_SECRET: 'f'.repeat(32),
      API_PUBLIC_URL: 'https://api.example.com',
    };
    expect(
      loadConfig({ ...requiredEnvironment, ...recorder, HOST: '0.0.0.0' })
        .journeyRecorder?.endpoint,
    ).toBe('http://127.0.0.1:3001/');
    expect(
      loadConfig({ ...requiredEnvironment, ...recorder, HOST: '::' })
        .journeyRecorder?.endpoint,
    ).toBe('http://127.0.0.1:3001/');
    expect(
      loadConfig({
        ...requiredEnvironment,
        ...recorder,
        HOST: '::1',
        PORT: '4100',
      }).journeyRecorder?.endpoint,
    ).toBe('http://[::1]:4100/');
  });

  it("reads AGENTRAIL_FEEDBACK_SLUG as Agentrail's own project, only beside FEEDBACK_PUBLIC_URL", () => {
    expect(
      loadConfig({
        ...requiredEnvironment,
        FEEDBACK_PUBLIC_URL: 'https://feedback.example.com',
        AGENTRAIL_FEEDBACK_SLUG: 'agentrail-mcp',
      }).feedback,
    ).toEqual({
      publicUrl: 'https://feedback.example.com',
      host: 'feedback.example.com',
      agentrailSlug: 'agentrail-mcp',
    });
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        AGENTRAIL_FEEDBACK_SLUG: 'agentrail-mcp',
      }),
    ).toThrow('AGENTRAIL_FEEDBACK_SLUG needs FEEDBACK_PUBLIC_URL');
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        FEEDBACK_PUBLIC_URL: 'https://feedback.example.com',
        AGENTRAIL_FEEDBACK_SLUG: 'Not A Slug',
      }),
    ).toThrow('AGENTRAIL_FEEDBACK_SLUG must be a feedback project slug');
  });

  // Self-hosted runs Core's own sign-in: no WorkOS key at all.
  const selfHostedEnvironment = {
    ...requiredEnvironment,
    APP_ENV: 'self-hosted',
    SESSION_SECRET: 'a-private-session-secret-of-at-least-32-chars',
    SMTP_HOST: 'mail.example.com',
    SMTP_FROM: 'Agentrail <no-reply@example.com>',
    WEB_APP_URL: 'https://app.example.com',
    INNGEST_BASE_URL: 'http://inngest.example.com:8288',
    INNGEST_DEV: '0',
    INNGEST_EVENT_KEY: 'example-inngest-event-key',
    INNGEST_SIGNING_KEY: '0123456789abcdef0123456789abcdef',
    INTEGRATION_TOKEN_KEY: Buffer.alloc(32, 123).toString('base64'),
  };

  // These cases fail if a published signing or encryption value is accepted
  // by self-hosted deployments, or if config silently restores one.
  it.each([
    ['SIMULATION_RUN_TOKEN_SECRET', SIMULATION_RUN_TOKEN_LOCAL_SECRET],
    ['SIMULATION_RUNNER_SECRET', SIMULATION_RUNNER_LOCAL_SECRET],
    ['INTEGRATION_TOKEN_KEY', INTEGRATION_TOKEN_LOCAL_KEY],
    ['INTEGRATION_TOKEN_KEY', INTEGRATION_TOKEN_LOCAL_KEY.replace(/=$/, '')],
    ['READINESS_WORKER_SECRET', READINESS_WORKER_LOCAL_SECRET],
    ['SDK_SETUP_RUNNER_SECRET', SDK_SETUP_RUNNER_LOCAL_SECRET],
  ])('rejects the published %s in self-hosted mode', (key, secret) => {
    expect(() =>
      loadConfig({ ...selfHostedEnvironment, [key]: secret }),
    ).toThrow(`${key} must not be the published development value`);
  });

  // Fails if someone makes self-hosted sign in without a private session
  // secret, or accepts the published one: anyone who reads this repository
  // could then mint a session for any account.
  it('refuses self-hosted without a private SESSION_SECRET', () => {
    expect(() =>
      loadConfig({ ...selfHostedEnvironment, SESSION_SECRET: undefined }),
    ).toThrow('SESSION_SECRET is required on self-hosted');
    expect(() =>
      loadConfig({
        ...selfHostedEnvironment,
        SESSION_SECRET: LOCAL_SESSION_SECRET,
      }),
    ).toThrow('SESSION_SECRET must not be the published development value');
  });

  it('leaves signup open by default and reads an explicit false as closed', () => {
    expect(loadConfig(selfHostedEnvironment).localAuth?.allowSignups).toBe(
      true,
    );
    expect(
      loadConfig({ ...selfHostedEnvironment, AGENTRAIL_ALLOW_SIGNUPS: 'false' })
        .localAuth?.allowSignups,
    ).toBe(false);
    expect(() =>
      loadConfig({ ...selfHostedEnvironment, AGENTRAIL_ALLOW_SIGNUPS: 'no' }),
    ).toThrow('AGENTRAIL_ALLOW_SIGNUPS');
  });

  // Fails if a self-hosted install needs a separate MCP URL for CLI sign-in.
  it('defaults the self-hosted MCP resource to the web origin, including loopback HTTP', () => {
    const config = loadConfig({
      ...selfHostedEnvironment,
      WEB_APP_URL: 'http://localhost:3000',
    });
    expect(config.localAuth?.connectedApps).toMatchObject({
      resource: 'http://localhost:3000/mcp',
      readOnlyResource: 'http://localhost:3000/mcp/readonly',
    });
  });

  it('serves the MCP sign-in from MCP_RESOURCE with keys derived from the secret', () => {
    const config = loadConfig({
      ...selfHostedEnvironment,
      MCP_RESOURCE: 'https://api.example.com/mcp',
    });
    expect(config.localAuth?.connectedApps).toEqual({
      resource: 'https://api.example.com/mcp',
      readOnlyResource: 'https://api.example.com/mcp/readonly',
      webAppUrl: 'https://app.example.com',
      cliClientId: 'agentrail-cli',
    });
  });

  it('boots the self-hosted API with private secrets and without hosted AI credentials', async () => {
    const config = loadConfig(selfHostedEnvironment);
    expect(config.appEnv).toBe('self-hosted');
    expect(config.externalAuth).toBeUndefined();
    expect(config.setupGeneration).toBeUndefined();
    expect(config.readiness).toBeUndefined();
    expect(config.sdkSetupAttempts?.runnerSecret).toBeUndefined();
    expect(config.inngest).toMatchObject({
      isDev: false,
      baseUrl: selfHostedEnvironment.INNGEST_BASE_URL,
    });
    // Liveness does not touch PostgreSQL. Keep the boot check in the unit tier.
    const app = await buildApp({
      config,
      database: {
        db: {} as DatabaseRuntime['db'],
        poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
        close: () => Promise.resolve(),
      },
    });
    try {
      expect(
        (await app.inject({ method: 'GET', url: '/health' })).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });

  // Fails if someone drops INNGEST_REALTIME_BASE_URL from self-hosted config.
  it('loads INNGEST_REALTIME_BASE_URL on self-hosted', () => {
    const configured = loadConfig({
      ...selfHostedEnvironment,
      INNGEST_REALTIME_BASE_URL: 'https://realtime.example.com',
    });
    expect(configured.inngest?.realtimeBaseUrl).toBe(
      'https://realtime.example.com',
    );
  });

  // Fails if someone allows standalone Core to start with INVITE_CODE_REQUIRED=true
  // without a databaseHooks extension, silently failing open while showing broken UI.
  it('refuses INVITE_CODE_REQUIRED=true in standalone Core without databaseHooks', async () => {
    const config = loadConfig({
      ...requiredEnvironment,
      INVITE_CODE_REQUIRED: 'true',
    });
    await expect(
      buildApp({
        config,
        database: {
          db: {} as DatabaseRuntime['db'],
          poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
          close: () => Promise.resolve(),
        },
      }),
    ).rejects.toThrow(
      'INVITE_CODE_REQUIRED=true requires the Cloud API entry point',
    );
  });

  it.each(['dev', 'prod'] as const)(
    'requires an explicit Inngest environment in deployed %s',
    (appEnv) => {
      expect(() =>
        loadConfig({
          ...requiredEnvironment,
          APP_ENV: appEnv,
          ...requiredExternalAuthEnvironment,
          ...requiredSetupProviderEnvironment,
          INNGEST_EVENT_KEY: 'event-key',
          INNGEST_SIGNING_KEY: 'signing-key',
          SENTRY_DSN: 'https://public@example.com/1',
          AGENTMAIL_API_KEY: 'agentmail-test-key',
          GIT_COMMIT_SHA: gitCommitSha,
        }),
      ).toThrow('INNGEST_ENV is required');
    },
  );

  it.each([
    'APP_ENV',
    'DATABASE_URL',
    'CORS_ALLOWED_ORIGINS',
    'DATABASE_POOL_MAX',
    'DATABASE_CONNECTION_TIMEOUT_MS',
    'DATABASE_IDLE_TIMEOUT_MS',
  ] as const)('rejects a missing %s', (key) => {
    expect(() =>
      loadConfig({ ...requiredEnvironment, [key]: undefined }),
    ).toThrow(`${key} is required`);
  });

  it.each([
    ['DATABASE_URL', 'not a url'],
    ['CORS_ALLOWED_ORIGINS', 'http://localhost:3000,not a url'],
  ] as const)('rejects an invalid URL in %s', (key, value) => {
    expect(() => loadConfig({ ...requiredEnvironment, [key]: value })).toThrow(
      `${key} must contain valid URLs`,
    );
  });

  it.each([
    [{ ...requiredEnvironment, APP_ENV: 'unknown' }, 'APP_ENV'],
    [
      { ...requiredEnvironment, APP_ENV: 'local', INNGEST_DEV: '0' },
      'INNGEST_DEV',
    ],
    [
      {
        ...requiredEnvironment,
        APP_ENV: 'local',
        INNGEST_DEV: '1',
        INNGEST_EVENT_KEY: 'local-key',
      },
      'Local Inngest must not use managed keys',
    ],
    [
      { ...requiredEnvironment, INNGEST_EVENT_KEY: 'test-managed-key' },
      'Test Inngest must not use Dev Server or managed keys',
    ],
    [
      { ...requiredEnvironment, APP_ENV: 'dev', INNGEST_DEV: '1' },
      'INNGEST_DEV',
    ],
    [
      {
        ...requiredEnvironment,
        APP_ENV: 'prod',
        INNGEST_EVENT_KEY: 'event-key',
        INNGEST_SIGNING_KEY: 'signing-key',
        INNGEST_ENV: 'argus-dev',
        SENTRY_DSN: 'https://public@example.com/1',
        AGENTMAIL_API_KEY: 'agentmail-test-key',
        GIT_COMMIT_SHA: ' ',
      },
      'GIT_COMMIT_SHA',
    ],
  ] as const)(
    'rejects invalid environment combinations',
    (environment, key) => {
      expect(() => loadConfig(environment)).toThrow(key);
    },
  );

  it.each(['abc123', 'g'.repeat(40), 'A'.repeat(40), 'a'.repeat(41)] as const)(
    'rejects a non-immutable GIT_COMMIT_SHA value',
    (gitSha) => {
      expect(() =>
        loadConfig({
          ...requiredEnvironment,
          APP_ENV: 'prod',
          INNGEST_EVENT_KEY: 'event-key',
          INNGEST_SIGNING_KEY: 'signing-key',
          INNGEST_ENV: 'argus-dev',
          SENTRY_DSN: 'https://public@example.com/1',
          AGENTMAIL_API_KEY: 'agentmail-test-key',
          GIT_COMMIT_SHA: gitSha,
        }),
      ).toThrow('GIT_COMMIT_SHA must be a full 40-character Git SHA');
    },
  );
});

describe("Ask Agentrail's model", () => {
  // Fails if someone moves the chat's default off GPT-6.1 Terra on OpenAI's
  // own API, which a self-hosted deployment reaches with its own key, or
  // breaks the setting that takes it to Claude.
  it.each([
    [
      undefined,
      {
        provider: 'openai',
        model: 'gpt-6.1-terra',
        apiKey: 'openai-key',
      },
    ],
    [
      'anthropic:claude-haiku-5-5',
      {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        apiKey: 'anthropic-key',
      },
    ],
  ] as const)('routes the chat %s', (route, expected) => {
    const configured = loadConfig({
      ...requiredEnvironment,
      OPENAI_API_KEY: 'openai-key',
      ANTHROPIC_API_KEY: 'anthropic-key',
      ...(route === undefined ? {} : { ASK_AGENTRAIL_MODEL: route }),
    });
    expect(configured.askAgentrail).toEqual(expected);
  });

  // Fails if someone lets the chat fall back to another provider when its
  // route's has no key: Anthropic's key would quietly pay for every answer.
  it('has no chat when its provider has no key, whatever other keys are set', () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      ANTHROPIC_API_KEY: 'anthropic-key',
    });
    expect(configured.askAgentrail).toBeUndefined();
  });

  // Fails if someone takes a malformed route as given, or replaces it
  // without naming the key.
  it('falls back to the default route for a malformed one, and names the key', () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      OPENAI_API_KEY: 'openai-key',
      ASK_AGENTRAIL_MODEL: 'gpt-6.1-terra',
    });
    expect(configured.askAgentrail?.provider).toBe('openai');
    expect(configured.configurationDiagnostics).toContain(
      'ASK_AGENTRAIL_MODEL',
    );
  });

  // Fails if someone makes Core build an Azure chat: Azure's credentials
  // are a deployment's own, and Core holds none.
  it('has no chat on an azure route in Core', () => {
    const configured = loadConfig({
      ...requiredEnvironment,
      ASK_AGENTRAIL_MODEL: 'azure:gpt-6.1-terra',
      AZURE_OPENAI_BASE_URL: 'https://example.openai.azure.test/openai/v1/',
      AZURE_OPENAI_API_KEY: 'azure-key',
    });
    expect(configured.askAgentrail).toBeUndefined();
  });
});
