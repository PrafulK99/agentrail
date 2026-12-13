import { SIMULATION_RUN_TOKEN_LOCAL_SECRET } from '@agentrail/simulation-tokens';
import { z } from 'zod';

/**
 * Every setting this application has, in one place.
 *
 * **Two of them are required, which is a deliberate departure from the rule
 * that new configuration is optional with a safe default.** That rule is about
 * tunables -- a timeout, a pool size, a port -- where a default is safe
 * because any value works. A signing secret has no safe default: invent one
 * and every deployment shares it, so any token minted anywhere is valid here.
 * A gateway that starts without its secret refuses every request while
 * looking perfectly healthy, which is the failure that is hardest to see. The
 * control plane's address is the same failure in another place: a gateway
 * without it forwards every call and records no run's spend.
 *
 * Provider keys are **not** required, and that is not an inconsistency. Which
 * providers exist is data -- a row in `simulation_agent_models` -- so the set
 * cannot be validated at startup against a list the gateway holds. A call for
 * a provider with no key configured is refused where it arrives, with the
 * provider named in the log. An image asks first (`GET /r/<token>`, answered
 * in `server.ts`), so a run this gateway cannot serve stops before its agent
 * is launched instead of being blamed on it.
 */
/** Printable ASCII and horizontal tab: what a header value may carry. */
const providerKey = z
  .string()
  .min(1, 'is set but empty')
  .regex(
    /^[\t\x20-\x7e]+$/,
    'must not contain a newline or a control character',
  );

const schema = z.object({
  /**
   * The port is a tunable with a safe default. It is not 3001: the control
   * plane is already there on a developer machine, and a gateway that silently
   * fails to bind is worse than one that says the port is taken.
   */
  AGENTRAIL_GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).catch(3002),

  /**
   * Loopback, because this process holds the provider keys and a developer
   * machine has no reason to offer them to its network. Containers on the
   * same machine still reach it: Docker Desktop forwards
   * `host.docker.internal` to the host's loopback (measured). A deployment,
   * where this process is in a container and its callers are in others, sets
   * `0.0.0.0` explicitly; there it sits in a private subnet with no load
   * balancer.
   */
  AGENTRAIL_GATEWAY_HOST: z.string().min(1).catch('127.0.0.1'),

  /**
   * Shared with the control plane, which mints what this verifies. Thirty-two
   * characters is not a style preference: an HMAC is only as strong as its
   * key, and a short one is guessable by the container presenting tokens to
   * us. A value that fails this is a configuration failure, not a warning.
   *
   * So is the published development value outside `local` and `test`; see
   * `readCredentialGatewayConfig`.
   */
  AGENTRAIL_RUN_TOKEN_SECRET: z
    .string({ error: 'is not set' })
    .min(32, 'must be at least 32 characters'),

  /**
   * Where the control plane is, which takes what each call spent. Its address
   * without a path, as the runner is given it.
   */
  AGENTRAIL_CONTROL_URL: z.url({
    error: (issue) =>
      issue.input === undefined ? 'is not set' : 'must be a URL',
  }),

  /**
   * The real keys runs use; nothing else in the simulation runtime holds
   * one. They are never sent anywhere but to their own provider, never
   * logged, and never written to disk.
   *
   * A key is checked against what an HTTP header may hold, because that is
   * the only thing we ever do with it, and because a key file saved with CRLF
   * line endings and several secret stores deliver a trailing carriage return
   * or newline -- `$(cat key-file)` strips the newline but keeps the carriage
   * return. Node refuses such a value by throwing as the request is
   * constructed, which -- measured -- took the whole process down on the
   * first call, with no answer to the container and no line in the log. It is
   * a configuration fault, so it is refused where configuration is read and
   * names the key, rather than surfacing as a run that failed for no stated
   * reason.
   */
  ANTHROPIC_API_KEY: providerKey.optional(),
  OPENAI_API_KEY: providerKey.optional(),
  AZURE_OPENAI_API_KEY: providerKey.optional(),
  CURSOR_API_KEY: providerKey.optional(),
  GEMINI_API_KEY: providerKey.optional(),
  XAI_API_KEY: providerKey.optional(),
  META_API_KEY: providerKey.optional(),
  DEEPSEEK_API_KEY: providerKey.optional(),

  /**
   * The Azure OpenAI resource used for OpenAI models when configured.
   * The API uses the same v1 base URL,
   * `https://<resource>.openai.azure.com/openai/v1/`. Each model is a
   * deployment named for it.
   */
  AZURE_OPENAI_BASE_URL: z
    .url({ protocol: /^https$/, error: 'must be an https URL' })
    .regex(
      /^https:\/\/[^/?#]+(\/[^?#]*)?\/v1\/?$/,
      "must be the resource's v1 API, https://<resource>.openai.azure.com/openai/v1/",
    )
    .optional(),

  /**
   * How long a provider gets to accept the connection and answer with its
   * headers. It does not bound the body: a model legitimately streams for
   * minutes, and an agent that thinks for four of them is the product working.
   * What it bounds is a provider that accepts a socket and then says nothing,
   * which would otherwise hold a run open until its own budget expired.
   */
  AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .catch(30_000),

  /** Idle time between requests on a reused HTTP connection. */
  AGENTRAIL_HTTP_KEEP_ALIVE_SECONDS: z.coerce.number().int().min(1).optional(),

  /**
   * How long shutdown waits for calls already in flight. A turn in progress is
   * a model's answer nobody else has a copy of, so it is worth waiting for.
   */
  AGENTRAIL_SHUTDOWN_SECONDS: z.coerce.number().int().min(1).catch(30),

  /**
   * A label on every log line. It also decides whether the published secret
   * is accepted, but that is read from the environment itself: this falls
   * back to `local`, and an unset variable must not count as one.
   */
  AGENTRAIL_ENVIRONMENT: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,31}$/)
    .catch('local'),

  /** How much the log says. A tunable, like everything else here. */
  AGENTRAIL_LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .catch('info'),

  /**
   * Where failures are reported, and the build they are reported against
   * (baked into the image by its Dockerfile). Required in dev and prod, where
   * a failure nobody is told about is a run that failed for no stated reason;
   * see `readCredentialGatewayConfig`. Locally they are left out.
   */
  AGENTRAIL_SENTRY_DSN: z.url('must be a URL').optional(),
  GIT_COMMIT_SHA: z.string().min(1, 'is set but empty').optional(),
});

/** The environments that must report their failures. */
const REPORTING_ENVIRONMENTS: readonly string[] = ['dev', 'prod'];

export type CredentialGatewayConfig = z.infer<typeof schema>;

/**
 * A configuration failure names each key once, with the rule it failed. Zod's
 * own messages describe the shape of a value nobody can see, so every rule
 * above that can fail says what it wants in its own words; what an operator
 * needs is which variable to set, and to what.
 */
export class CredentialGatewayConfigurationError extends Error {
  override readonly name = 'CredentialGatewayConfigurationError';

  constructor(public readonly problems: ReadonlyMap<string, string>) {
    super(
      `the credential gateway cannot start: ${[...problems]
        .map(([key, rule]) => `${key} ${rule}`)
        .join('; ')}`,
    );
  }
}

export function readCredentialGatewayConfig(
  environment: Readonly<Record<string, string | undefined>>,
): CredentialGatewayConfig {
  const settings: Readonly<Record<string, string | undefined>> = {
    ...environment,
    AGENTRAIL_CONTROL_URL:
      environment.AGENTRAIL_CONTROL_URL ?? environment.ARGUS_CONTROL_URL,
    AGENTRAIL_ENVIRONMENT:
      environment.AGENTRAIL_ENVIRONMENT ?? environment.ARGUS_ENVIRONMENT,
    AGENTRAIL_GATEWAY_HOST:
      environment.AGENTRAIL_GATEWAY_HOST ?? environment.ARGUS_GATEWAY_HOST,
    AGENTRAIL_GATEWAY_PORT:
      environment.AGENTRAIL_GATEWAY_PORT ?? environment.ARGUS_GATEWAY_PORT,
    AGENTRAIL_HTTP_KEEP_ALIVE_SECONDS:
      environment.AGENTRAIL_HTTP_KEEP_ALIVE_SECONDS ??
      environment.ARGUS_HTTP_KEEP_ALIVE_SECONDS,
    AGENTRAIL_LOG_LEVEL:
      environment.AGENTRAIL_LOG_LEVEL ?? environment.ARGUS_LOG_LEVEL,
    AGENTRAIL_RUN_TOKEN_SECRET:
      environment.AGENTRAIL_RUN_TOKEN_SECRET ??
      environment.ARGUS_RUN_TOKEN_SECRET,
    AGENTRAIL_SENTRY_DSN:
      environment.AGENTRAIL_SENTRY_DSN ?? environment.ARGUS_SENTRY_DSN,
    AGENTRAIL_SHUTDOWN_SECONDS:
      environment.AGENTRAIL_SHUTDOWN_SECONDS ??
      environment.ARGUS_SHUTDOWN_SECONDS,
    AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS:
      environment.AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS ??
      environment.ARGUS_UPSTREAM_HEADERS_TIMEOUT_MS,
  };
  const parsed = schema.safeParse(settings);
  // The first rule each key failed, and only that: an empty key fails both
  // its length and its pattern, and naming it twice said nothing more.
  const problems = new Map<string, string>();
  for (const issue of parsed.error?.issues ?? []) {
    const key = issue.path.join('.');
    if (!problems.has(key)) problems.set(key, issue.message);
  }
  // Anyone who can read this repository can mint a token with the published
  // value, and measured: with `AGENTRAIL_ENVIRONMENT=prod`, a token forged with
  // it was admitted. So it needs the environment to say `local` or `test` in
  // so many words. Read from the environment itself rather than the parsed
  // value, which falls back to `local` when the variable is unset -- a
  // deployment that forgot to name itself must not be the one that lets it in.
  if (
    settings.AGENTRAIL_RUN_TOKEN_SECRET === SIMULATION_RUN_TOKEN_LOCAL_SECRET &&
    settings.AGENTRAIL_ENVIRONMENT !== 'local' &&
    settings.AGENTRAIL_ENVIRONMENT !== 'test'
  ) {
    problems.set(
      'AGENTRAIL_RUN_TOKEN_SECRET',
      'must not be the published development value unless AGENTRAIL_ENVIRONMENT is local or test',
    );
  }
  const named = settings.AGENTRAIL_ENVIRONMENT;
  if (named !== undefined && REPORTING_ENVIRONMENTS.includes(named))
    for (const key of ['AGENTRAIL_SENTRY_DSN', 'GIT_COMMIT_SHA'] as const)
      if (settings[key] === undefined)
        problems.set(key, `is not set, and ${named} reports its failures`);
  if (!parsed.success || problems.size > 0) {
    throw new CredentialGatewayConfigurationError(problems);
  }
  return parsed.data;
}
