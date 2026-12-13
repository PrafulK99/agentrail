import {
  SIMULATION_RUN_TOKEN_LOCAL_SECRET,
  SIMULATION_RUNNER_LOCAL_SECRET,
} from '@agentrail/simulation-tokens';
import { z } from 'zod';

/**
 * Every setting this application has, in one place.
 *
 * Every one in this schema is tunable and has a safe default, so none of
 * them can prevent the runner from starting -- except a record bucket named
 * without its region, which has none. A value that will not parse falls back
 * to its default rather than blocking: a pool size or a timeout is not a
 * reason to refuse to run. It is named on stderr when it does -- see
 * `fellBackToADefault`.
 *
 * Two are not tunable and are kept out of it: where failures are reported and
 * the build reporting them. See `telemetrySchema`.
 */
const schema = z.object({
  /** Deployed this is `/var/lib/argus/runs`; a developer machine needs no
   * configuration to work. */
  AGENTRAIL_RUN_ROOT: z.string().min(1).catch('/tmp/argus/runs'),

  /**
   * Thirty minutes is a starting point to be revisited against real
   * runs, not a measured limit, and it is stated here exactly once.
   */
  AGENTRAIL_RUN_TIME_BUDGET_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .catch(30 * 60),

  /**
   * How long a container gets between SIGTERM and SIGKILL. A guess: it is what
   * the capability spike used, and nothing has measured what a real agent
   * needs to finish copying its session out.
   */
  AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS: z.coerce
    .number()
    .int()
    .min(0)
    .catch(10),

  /** So a test, or an operator on a host with a wrapper, can point elsewhere. */
  AGENTRAIL_DOCKER_BINARY: z.string().min(1).catch('docker'),
  AGENTRAIL_GIT_BINARY: z.string().min(1).catch('git'),

  /**
   * What prepared repository images are built `FROM`: deployed,
   * `<registry>/argus/run-base:current`, the tag every push of the base moves.
   * Pulled before each build, so a moved tag is honoured.
   *
   * Where those images are pushed, without a tag: deployed,
   * `<account>.dkr.ecr.<region>.amazonaws.com/argus/prepared-repositories`.
   * Pushed with this host's own credentials, which Docker finds.
   *
   * Neither has a default a registry could be guessed from, and the daemon
   * will not start without both: any runner that asks for work may be handed
   * a repository to build. Deployed, the machine's first boot writes both.
   * `run-once` needs neither.
   */
  AGENTRAIL_RUN_BASE_IMAGE: z.string().min(1).optional().catch(undefined),
  AGENTRAIL_PREPARED_IMAGE_REPOSITORY: z
    .string()
    .min(1)
    .optional()
    .catch(undefined),

  /**
   * The browser image a run with a browser setup starts, beside the agent:
   * deployed, `<registry>/argus/run-browser@<digest>`, set by the machine's
   * deploy settings as the runner's own image is (runtime LLD 10.2). It is
   * what each such run records in `browser/image-digest.txt`. Unset, a run
   * that names a browser setup could not start, with its browser's sentence.
   */
  AGENTRAIL_BROWSER_IMAGE: z.string().min(1).optional().catch(undefined),

  /**
   * Where the record is stored. The filesystem backend is the local one, and
   * nothing above storage branches on which it is.
   */
  AGENTRAIL_RECORD_ROOT: z.string().min(1).catch('/tmp/argus/records'),
  AGENTRAIL_RECORD_STORAGE_PROFILE: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .catch('local'),

  /**
   * The deployed bucket, set by the infrastructure stack, which replaces this
   * host whenever the runner changes and whose API reads the record from
   * elsewhere. With a bucket the record goes there instead of under
   * AGENTRAIL_RECORD_ROOT, and its region has to be given too: there is no safe
   * default for one. The credentials are this host's own role, which the AWS
   * SDK finds, so no key is configured here.
   */
  AGENTRAIL_RECORD_BUCKET: z.string().min(1).optional().catch(undefined),
  AGENTRAIL_RECORD_REGION: z.string().min(1).optional().catch(undefined),

  /**
   * Where the control plane is. The daemon has nothing to ask without it, so
   * unlike everything else here it has no useful default -- but it still does
   * not block startup: `run-once` needs no control plane at all, and refusing
   * to load configuration would stop a tool that works.
   */
  AGENTRAIL_CONTROL_URL: z.string().url().catch('http://127.0.0.1:3001'),

  /**
   * Where the credential gateway is, as a container on this host can reach
   * it. Only `run-once` reads it: a claimed run is handed the address the
   * control plane resolved, because the control plane is what knows where the
   * gateway is deployed.
   */
  AGENTRAIL_GATEWAY_URL: z
    .string()
    .url()
    .catch('http://host.docker.internal:3002'),

  /** Dedicated gateway ALB subnets, set by the deployed runner's first boot. */
  AGENTRAIL_GATEWAY_ALB_CIDRS: z.string().min(1).optional(),

  /**
   * Names every run resolves to a fixed address before any DNS lookup:
   * `name=address` pairs separated by commas. They are set on the run's
   * network proxy, whose hosts file the agent's container shares. For a lab
   * whose site is a container on this host; unset,
   * a run resolves names as any machine does. A value that is not that shape
   * stops the process, because a run that silently lost its site would
   * reach the internet instead.
   */
  AGENTRAIL_RUN_EXTRA_HOSTS: z
    .string()
    .regex(/^[a-z0-9.-]+=[0-9a-f.:]+(,[a-z0-9.-]+=[0-9a-f.:]+)*$/u)
    .transform((value) =>
      value.split(',').map((pair) => pair.replace('=', ':')),
    )
    .optional(),

  /**
   * Shared with the control plane and the gateway. Only `run-once` uses it --
   * the daemon is handed tokens that were already minted. The local default
   * is what makes `run-once` work against a locally started gateway with no
   * configuration at all; a deployed runner never mints anything.
   */
  AGENTRAIL_RUN_TOKEN_SECRET: z
    .string()
    .min(32)
    .catch(SIMULATION_RUN_TOKEN_LOCAL_SECRET),

  /**
   * Shared with the control plane, which will not answer a call without a
   * proof that this host holds it. The value itself never crosses the wire.
   */
  AGENTRAIL_RUNNER_SECRET: z
    .string()
    .min(32)
    .catch(SIMULATION_RUNNER_LOCAL_SECRET),

  /**
   * Which host this is. Recorded on every attempt so an operator can see
   * where a run went; it is an identifier, not an authority, and the control
   * plane checks nothing about it.
   */
  AGENTRAIL_RUNNER_ID: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .catch('runner'),

  /**
   * How many containers at once. Four is a starting point, not a measured
   * ceiling: two agents on one host took 233s and 225s against a 214s
   * baseline, because an agent spends its time waiting on a model rather than
   * burning CPU.
   */
  AGENTRAIL_RUN_CONCURRENCY: z.coerce.number().int().min(1).max(64).catch(4),

  /**
   * A third of the lease the control plane hands out, so two beats can be
   * lost before anyone concludes this host is gone.
   */
  AGENTRAIL_HEARTBEAT_SECONDS: z.coerce.number().int().min(1).catch(20),

  /**
   * How often a running agent's log so far is written for the run's page to
   * read. The page asks as often, so a line shows within about two of these.
   */
  AGENTRAIL_LIVE_LOG_SECONDS: z.coerce.number().int().min(1).catch(10),

  /** How long to wait after being told there is nothing to do. */
  AGENTRAIL_IDLE_POLL_SECONDS: z.coerce.number().int().min(1).catch(5),

  /** Every outbound call to the control plane is bounded. */
  AGENTRAIL_CONTROL_TIMEOUT_MS: z.coerce.number().int().min(100).catch(10_000),

  /**
   * The wait between tries to deliver an ending: this, times the try, up to
   * three times this. There is no count of tries -- an ending is tried until
   * it is taken, refused, or the attempt is no longer ours.
   */
  AGENTRAIL_REPORT_BACKOFF_MS: z.coerce.number().int().min(10).catch(2_000),

  /**
   * How long shutdown waits for in-flight runs to finish writing and report
   * before their containers are stopped regardless. Never leave a container
   * running: it holds a credential and nothing will ever collect it.
   */
  AGENTRAIL_SHUTDOWN_SECONDS: z.coerce.number().int().min(1).catch(120),

  /**
   * Whether an SDK setup's agent starts with `--security-opt
   * no-new-privileges`, so neither `sudo` nor any setuid program can raise
   * a customer's install script to root in its container (HLD Q10). On by
   * default; `false` turns it off, by adding it to the setup job
   * definition's environment, if the prod egress check shows a package
   * manager the instructions name needs root. Read only in the setup pool.
   */
  AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .catch(true),

  /** `local`, `test`, or the deployed environment's name, as reports carry it. */
  AGENTRAIL_ENVIRONMENT: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,31}$/)
    .catch('local'),

  /** How much the log says. A tunable, like everything else here. */
  AGENTRAIL_LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .catch('info'),
});

/**
 * Where this process reports, and the commit it was built from, which Sentry
 * calls the release. Required wherever the runner is deployed, because a
 * deployed runner that cannot report is a host that can stop working with
 * nothing saying so -- and a fallback would be exactly that. `local` and
 * `test` start without them, and report nothing.
 */
const telemetrySchema = z.object({
  AGENTRAIL_SENTRY_DSN: z.string().url(),
  GIT_COMMIT_SHA: z.string().min(1),
});

export type RunnerConfig = z.infer<typeof schema> & {
  /** Absent in `local` and `test`. */
  readonly telemetry:
    { readonly dsn: string; readonly release: string } | undefined;
};

/**
 * A setting the runner needs is missing, or names something it cannot use.
 * Raised while the process starts, before any run is taken.
 */
export class RunnerConfigurationError extends Error {
  override readonly name = 'RunnerConfigurationError';
}

function runnerEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
  return {
    ...environment,
    AGENTRAIL_BROWSER_IMAGE:
      environment.AGENTRAIL_BROWSER_IMAGE ?? environment.ARGUS_BROWSER_IMAGE,
    AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS:
      environment.AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS ??
      environment.ARGUS_CONTAINER_STOP_GRACE_SECONDS,
    AGENTRAIL_CONTROL_TIMEOUT_MS:
      environment.AGENTRAIL_CONTROL_TIMEOUT_MS ??
      environment.ARGUS_CONTROL_TIMEOUT_MS,
    AGENTRAIL_CONTROL_URL:
      environment.AGENTRAIL_CONTROL_URL ?? environment.ARGUS_CONTROL_URL,
    AGENTRAIL_DOCKER_BINARY:
      environment.AGENTRAIL_DOCKER_BINARY ?? environment.ARGUS_DOCKER_BINARY,
    AGENTRAIL_ENVIRONMENT:
      environment.AGENTRAIL_ENVIRONMENT ?? environment.ARGUS_ENVIRONMENT,
    AGENTRAIL_GATEWAY_ALB_CIDRS:
      environment.AGENTRAIL_GATEWAY_ALB_CIDRS ??
      environment.ARGUS_GATEWAY_ALB_CIDRS,
    AGENTRAIL_GATEWAY_URL:
      environment.AGENTRAIL_GATEWAY_URL ?? environment.ARGUS_GATEWAY_URL,
    AGENTRAIL_GIT_BINARY:
      environment.AGENTRAIL_GIT_BINARY ?? environment.ARGUS_GIT_BINARY,
    AGENTRAIL_HEARTBEAT_SECONDS:
      environment.AGENTRAIL_HEARTBEAT_SECONDS ??
      environment.ARGUS_HEARTBEAT_SECONDS,
    AGENTRAIL_IDLE_POLL_SECONDS:
      environment.AGENTRAIL_IDLE_POLL_SECONDS ??
      environment.ARGUS_IDLE_POLL_SECONDS,
    AGENTRAIL_LIVE_LOG_SECONDS:
      environment.AGENTRAIL_LIVE_LOG_SECONDS ??
      environment.ARGUS_LIVE_LOG_SECONDS,
    AGENTRAIL_LOG_LEVEL:
      environment.AGENTRAIL_LOG_LEVEL ?? environment.ARGUS_LOG_LEVEL,
    AGENTRAIL_PREPARED_IMAGE_REPOSITORY:
      environment.AGENTRAIL_PREPARED_IMAGE_REPOSITORY ??
      environment.ARGUS_PREPARED_IMAGE_REPOSITORY,
    AGENTRAIL_RECORD_BUCKET:
      environment.AGENTRAIL_RECORD_BUCKET ?? environment.ARGUS_RECORD_BUCKET,
    AGENTRAIL_RECORD_REGION:
      environment.AGENTRAIL_RECORD_REGION ?? environment.ARGUS_RECORD_REGION,
    AGENTRAIL_RECORD_ROOT:
      environment.AGENTRAIL_RECORD_ROOT ?? environment.ARGUS_RECORD_ROOT,
    AGENTRAIL_RECORD_STORAGE_PROFILE:
      environment.AGENTRAIL_RECORD_STORAGE_PROFILE ??
      environment.ARGUS_RECORD_STORAGE_PROFILE,
    AGENTRAIL_REPORT_BACKOFF_MS:
      environment.AGENTRAIL_REPORT_BACKOFF_MS ??
      environment.ARGUS_REPORT_BACKOFF_MS,
    AGENTRAIL_RUNNER_ID:
      environment.AGENTRAIL_RUNNER_ID ?? environment.ARGUS_RUNNER_ID,
    AGENTRAIL_RUNNER_SECRET:
      environment.AGENTRAIL_RUNNER_SECRET ?? environment.ARGUS_RUNNER_SECRET,
    AGENTRAIL_RUN_BASE_IMAGE:
      environment.AGENTRAIL_RUN_BASE_IMAGE ?? environment.ARGUS_RUN_BASE_IMAGE,
    AGENTRAIL_RUN_CONCURRENCY:
      environment.AGENTRAIL_RUN_CONCURRENCY ??
      environment.ARGUS_RUN_CONCURRENCY,
    AGENTRAIL_RUN_EXTRA_HOSTS:
      environment.AGENTRAIL_RUN_EXTRA_HOSTS ??
      environment.ARGUS_RUN_EXTRA_HOSTS,
    AGENTRAIL_RUN_ROOT:
      environment.AGENTRAIL_RUN_ROOT ?? environment.ARGUS_RUN_ROOT,
    AGENTRAIL_RUN_TIME_BUDGET_SECONDS:
      environment.AGENTRAIL_RUN_TIME_BUDGET_SECONDS ??
      environment.ARGUS_RUN_TIME_BUDGET_SECONDS,
    AGENTRAIL_RUN_TOKEN_SECRET:
      environment.AGENTRAIL_RUN_TOKEN_SECRET ??
      environment.ARGUS_RUN_TOKEN_SECRET,
    AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES:
      environment.AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES ??
      environment.ARGUS_SDK_SETUP_NO_NEW_PRIVILEGES,
    AGENTRAIL_SENTRY_DSN:
      environment.AGENTRAIL_SENTRY_DSN ?? environment.ARGUS_SENTRY_DSN,
    AGENTRAIL_SHUTDOWN_SECONDS:
      environment.AGENTRAIL_SHUTDOWN_SECONDS ??
      environment.ARGUS_SHUTDOWN_SECONDS,
  };
}

export function readRunnerConfig(
  environment: Readonly<Record<string, string | undefined>>,
): RunnerConfig {
  const settings = runnerEnvironment(environment);
  const config = schema.parse(settings);
  if (
    config.AGENTRAIL_ENVIRONMENT === 'local' ||
    config.AGENTRAIL_ENVIRONMENT === 'test'
  ) {
    return { ...config, telemetry: undefined };
  }
  const telemetry = telemetrySchema.safeParse(settings);
  if (!telemetry.success) {
    // Each key once, by name: what is wrong with it is the operator's to see
    // in the environment, and a value is never repeated into a log.
    const keys = [
      ...new Set(telemetry.error.issues.map((issue) => issue.path.join('.'))),
    ];
    throw new RunnerConfigurationError(
      `${keys.join(' and ')} must be set when AGENTRAIL_ENVIRONMENT is ${config.AGENTRAIL_ENVIRONMENT}: a deployed runner reports its failures`,
    );
  }
  return {
    ...config,
    telemetry: {
      dsn: telemetry.data.AGENTRAIL_SENTRY_DSN,
      release: telemetry.data.GIT_COMMIT_SHA,
    },
  };
}

/**
 * The settings the environment gave a value that did not take effect.
 *
 * A fallback never blocks startup, but a value that was quietly replaced is a
 * setting somebody believes is in force: a runner secret one character short
 * becomes the published one, and every call to the control plane is refused
 * with nothing saying why. Each value is checked against its own setting's
 * rule rather than compared with what it became, so ` 20` is not reported
 * for being spelled differently from the 20 it was read as.
 */
export function fellBackToADefault(
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  const settings = runnerEnvironment(environment);
  return Object.entries(schema.shape)
    .filter(
      ([key, setting]) =>
        settings[key] !== undefined &&
        !setting.unwrap().safeParse(settings[key]).success,
    )
    .map(([key]) => key);
}

/**
 * Which work this daemon claims: simulations' (runs, preparations, probes and
 * inspections), or, with `AGENTRAIL_WORK_POOL=sdk_setup`, SDK setup attempts
 * alone. Not a tunable:
 * a mistyped pool would claim the other pool's work with the wrong secret,
 * so anything else stops the process.
 */
export type WorkPool = 'simulations' | 'sdk_setup';

export function readWorkPool(environment: NodeJS.ProcessEnv): WorkPool {
  const pool = environment.AGENTRAIL_WORK_POOL ?? environment.ARGUS_WORK_POOL;
  if (pool === undefined) return 'simulations';
  if (pool === 'sdk_setup') return pool;
  throw new RunnerConfigurationError(
    'AGENTRAIL_WORK_POOL must be sdk_setup, or unset for simulations',
  );
}

/** Daemon-only settings. Local one-shot commands do not claim work. */
export function readDaemonMode(environment: NodeJS.ProcessEnv) {
  const mode =
    environment.AGENTRAIL_WORKER_MODE ?? environment.ARGUS_WORKER_MODE;
  if (mode === 'service') return { kind: mode } as const;
  if (mode !== 'exit-when-empty')
    throw new RunnerConfigurationError(
      'AGENTRAIL_WORKER_MODE must be service or exit-when-empty',
    );
  const slot = z
    .object({
      AWS_BATCH_JOB_ID: z
        .string()
        .regex(/^[a-zA-Z0-9_:-]+$/)
        .max(255),
      AGENTRAIL_WORKER_SCOPE: z.string().regex(/^slot-[0-9]+$/),
      AGENTRAIL_SLOT_MAX_AGE_SECONDS: z.coerce
        .number()
        .int()
        .positive()
        .max(2_147_483),
      AGENTRAIL_SLOT_CPU_MILLICORES: z.coerce.number().int().positive(),
      AGENTRAIL_SLOT_MEMORY_MIB: z.coerce.number().int().positive(),
    })
    .safeParse({
      ...environment,
      AGENTRAIL_SLOT_CPU_MILLICORES:
        environment.AGENTRAIL_SLOT_CPU_MILLICORES ??
        environment.ARGUS_SLOT_CPU_MILLICORES,
      AGENTRAIL_SLOT_MAX_AGE_SECONDS:
        environment.AGENTRAIL_SLOT_MAX_AGE_SECONDS ??
        environment.ARGUS_SLOT_MAX_AGE_SECONDS,
      AGENTRAIL_SLOT_MEMORY_MIB:
        environment.AGENTRAIL_SLOT_MEMORY_MIB ??
        environment.ARGUS_SLOT_MEMORY_MIB,
      AGENTRAIL_WORKER_SCOPE:
        environment.AGENTRAIL_WORKER_SCOPE ?? environment.ARGUS_WORKER_SCOPE,
    });
  if (!slot.success) {
    const keys = slot.error.issues
      .map((issue) => issue.path.join('.'))
      .join(', ');
    throw new RunnerConfigurationError(
      `missing or invalid slot configuration: ${keys}`,
    );
  }
  return {
    kind: mode,
    owner: slot.data.AWS_BATCH_JOB_ID,
    slice: `argus-${slot.data.AGENTRAIL_WORKER_SCOPE}.slice`,
    maxAgeMs: slot.data.AGENTRAIL_SLOT_MAX_AGE_SECONDS * 1000,
    cpuMillicores: slot.data.AGENTRAIL_SLOT_CPU_MILLICORES,
    memoryMiB: slot.data.AGENTRAIL_SLOT_MEMORY_MIB,
  } as const;
}
