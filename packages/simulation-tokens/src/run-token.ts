import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The run token: what a container presents instead of a provider key.
 *
 * Three parties handle it and two of them have to agree on it byte for byte.
 * The control plane mints one per execution; the container carries it without
 * knowing what it is; the credential gateway verifies it and swaps it for the
 * real key. It lives in a package of its own because two independent
 * implementations of one signed format is a drift bug waiting for the first
 * field, and because neither of the two applications that use it can own a
 * format the other depends on.
 *
 * **It carries its own validity, so the gateway needs no database and no call
 * to the control plane.** Admission is arithmetic: check the signature, check
 * the clock. A gateway restart loses nothing because there was nothing to
 * lose. The alternative -- the runner registering each run with the gateway --
 * puts admission state in memory, where a restart means live runs can no
 * longer authenticate.
 *
 * **What it gives up.** A token stays valid until its expiry -- the run's own
 * time budget plus the margin below -- however early its run ended. The
 * container it lived in has been destroyed, but the token can outlive it in
 * the record: on every failed call Codex prints its request URL, token
 * included, into its event stream, its stderr and its session file, and the
 * runner stores those verbatim. It works only through the gateway, and only
 * until it expires.
 */

/**
 * `sk-` because an agent may check the shape of what it is handed before it
 * will attach it: Codex writes its credential to a file during login, and a
 * login that refuses the value never reaches a provider at all. `argus` so a
 * key that turns up in someone's log says whose it is, and that it is worth
 * nothing outside its run. Exported so a check of what leaves a run (SDK
 * setup's report and pull request)
 * looks for the same prefix the gateway admits.
 */
export const SIMULATION_RUN_TOKEN_PREFIX = 'sk-argus-';

/**
 * Where a token is presented. Every call a container makes is addressed
 * `/r/<token>/<the provider's own path>`, because the token has to be on the
 * request itself: one measured agent opens its connection with a request
 * carrying no credential header at all.
 *
 * The mount, the URL that carries it and the margin below live beside the
 * format for one reason -- three parties build or parse this shape, and a
 * spelling that drifts between them fails every call in a deployment with a
 * 404 that reads like a misconfigured base URL rather than a refusal.
 */
export const SIMULATION_RUN_TOKEN_MOUNT = '/r/';

/**
 * How much longer than its own time budget a run's token stays valid.
 *
 * A guess, and stated once. The token is minted when the run is claimed, and
 * the container that uses it does not start until the image has been pulled
 * and the repository cloned -- so the window has to cover that preparation,
 * the budget itself, and the grace period between the stop signal and the
 * kill. Five minutes covers all three on everything measured so far. It is
 * deliberately not configurable: it bounds how long a token outlives its run,
 * which is not a knob anyone should reach for from an environment file.
 */
export const SIMULATION_RUN_TOKEN_MARGIN_SECONDS = 5 * 60;

/**
 * The signing secret a developer machine runs on, published here once so the
 * control plane, a runner and a locally started gateway agree with nothing
 * else configured.
 *
 * Published means anyone who can read this repository can mint a token with
 * it, so a deployment may not use it: the control plane refuses to boot with
 * it in `dev` and `prod`, and the gateway refuses it unless
 * `ARGUS_ENVIRONMENT` says `local` or `test` explicitly. Requiring the secret
 * to be *set* is not enough -- the runner's README tells an operator to type
 * this value to run locally, so setting it is the likely mistake rather than
 * an unlikely one.
 */
export const SIMULATION_RUN_TOKEN_LOCAL_SECRET =
  'argus-local-development-run-token-secret';

/**
 * The base URL a container is handed, with its token already in the path.
 *
 * `suffix` is the provider's own convention and nothing to do with the token:
 * Anthropic's clients take a host and append `/v1` themselves, OpenAI's take a
 * base that already includes it. Trailing slashes on the gateway's address are
 * stripped here so every caller produces one shape -- an address ending in `/`
 * would otherwise yield `//r/<token>`, which is not this mount and is refused
 * as an unmounted path.
 */
export function simulationRunTokenBaseUrl(input: {
  readonly gatewayBaseUrl: string;
  readonly token: string;
  readonly suffix: string;
}): string {
  const gateway = input.gatewayBaseUrl.replace(/\/+$/, '');
  return `${gateway}${SIMULATION_RUN_TOKEN_MOUNT}${input.token}${input.suffix}`;
}

/** Bumped when the payload's meaning changes. An unknown version is refused. */
const VERSION = 1;

interface TokenPayload {
  readonly v: number;
  /**
   * The execution, not the run. An execution is one attempt: the record, the
   * ending and the provider spend all attach to it, and it is the only
   * identifier the runner ever sends back. A run whose first host died has two
   * attempts, and the calls one of them made are not the calls of the other.
   */
  readonly e: string;
  /** Which provider this run froze. The gateway forwards nowhere else. */
  readonly p: string;
  /** Expiry, whole seconds since the epoch. */
  readonly x: number;
  /** Frozen org BYOK provider credential id, when this run uses BYOK. */
  readonly b?: string;
}

export interface SimulationRunTokenClaims {
  readonly executionId: string;
  readonly provider: string;
  readonly expiresAt: Date;
  readonly byokCredentialId?: string;
}

/**
 * Why a token was refused. The caller is never told -- a container that learns
 * which part of its token was wrong learns how to make a better one -- but an
 * operator needs the difference between a run that ended and a secret that
 * does not match.
 */
export type SimulationRunTokenRejection =
  'malformed' | 'version' | 'signature' | 'expired';

export type SimulationRunTokenVerification =
  | { readonly kind: 'valid'; readonly claims: SimulationRunTokenClaims }
  | { readonly kind: 'invalid'; readonly reason: SimulationRunTokenRejection };

/**
 * The signature covers the prefix as well as the body, so the two formats in
 * this package are different domains rather than the same signed string wearing
 * two labels.
 *
 * Without it, one secret configured for both -- four environment names for two
 * secrets make that a configuration mistake rather than an impossibility --
 * lets a run token be relabelled as a runner stamp and accepted. That token is
 * the one thing untrusted agent code inside a container holds, and a stamp
 * opens the routes that hand out prompts and mint further tokens.
 */
function sign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret)
    .update(SIMULATION_RUN_TOKEN_PREFIX)
    .update(body)
    .digest();
}

/**
 * Mints a token for one execution, valid until `expiresAt`.
 *
 * The caller decides the expiry because only the control plane knows the run:
 * the window is that run's own time budget plus enough margin for a container
 * still finishing when the budget ends.
 */
export function mintSimulationRunToken(input: {
  readonly secret: string;
  readonly executionId: string;
  readonly provider: string;
  readonly expiresAt: Date;
  readonly byokCredentialId?: string | undefined;
}): string {
  const payload: TokenPayload = {
    v: VERSION,
    e: input.executionId,
    p: input.provider,
    x: Math.floor(input.expiresAt.getTime() / 1000),
    ...(input.byokCredentialId === undefined
      ? {}
      : { b: input.byokCredentialId }),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  return `${SIMULATION_RUN_TOKEN_PREFIX}${body}.${sign(input.secret, body).toString('base64url')}`;
}

/**
 * Verifies a token and returns what it claims.
 *
 * The signature covers the encoded payload text rather than the decoded
 * object, so there is one string a signature can be checked against and no
 * room for two encodings of one claim to disagree.
 */
export function verifySimulationRunToken(input: {
  readonly secret: string;
  readonly token: string;
  readonly now: Date;
}): SimulationRunTokenVerification {
  if (!input.token.startsWith(SIMULATION_RUN_TOKEN_PREFIX)) {
    return { kind: 'invalid', reason: 'malformed' };
  }
  const [body, signature, ...rest] = input.token
    .slice(SIMULATION_RUN_TOKEN_PREFIX.length)
    .split('.');
  // `rest` is not slack: without it a valid token with anything appended
  // after a second dot verifies, and one credential then has infinitely many
  // spellings. The body needs no alphabet check -- the signature is computed
  // over this exact text, so a body we did not write fails the comparison
  // whatever characters it holds. The signature is another matter, below.
  if (body === undefined || signature === undefined || rest.length > 0) {
    return { kind: 'invalid', reason: 'malformed' };
  }

  const expected = sign(input.secret, body);
  const presented = Buffer.from(signature, 'base64url');
  // Node decodes base64url leniently: it skips characters outside the
  // alphabet, ignores padding, and drops the unused low bits of the last
  // character. So a real signature with `=`, `%` or `!!!!` appended, or with
  // those bits changed, decodes to the same bytes -- one credential, many
  // spellings. Only the spelling we mint encodes back to itself.
  if (presented.toString('base64url') !== signature) {
    return { kind: 'invalid', reason: 'malformed' };
  }
  // Length first: `timingSafeEqual` throws on a mismatch, and a token is
  // outside data whose length we do not control.
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  ) {
    return { kind: 'invalid', reason: 'signature' };
  }

  // Only past this line is the payload content we have proved we wrote, and
  // the cast below is sound rather than optimistic: the signature covers the
  // domain, the version is checked, and the single mint site builds the
  // payload from a typed literal, so every field is present by construction.
  //
  // That chain matters. Before the domain was signed, a payload from the other
  // format reached here missing its expiry field, and the comparison below
  // became `NaN`, which is neither greater nor less than anything -- so the
  // check ran and enforced nothing. A shape check here would be unreachable
  // now; what stops that class returning is the signature and the type.
  const payload: unknown = JSON.parse(
    Buffer.from(body, 'base64url').toString('utf8'),
  );
  const claims = payload as TokenPayload;
  if (claims.v !== VERSION) return { kind: 'invalid', reason: 'version' };

  const expiresAt = new Date(claims.x * 1000);
  if (expiresAt.getTime() <= input.now.getTime()) {
    return { kind: 'invalid', reason: 'expired' };
  }

  return {
    kind: 'valid',
    claims: {
      executionId: claims.e,
      provider: claims.p,
      expiresAt,
      ...(claims.b === undefined ? {} : { byokCredentialId: claims.b }),
    },
  };
}
