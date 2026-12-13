import {
  SIMULATION_RUN_TOKEN_MOUNT,
  verifySimulationRunToken,
  type SimulationRunTokenRejection,
} from '@agentrail/simulation-tokens';

/**
 * Who is calling, and what are they asking for.
 *
 * Every call a container makes arrives as `/r/<token>/<the provider's own
 * path>`, because the token has to be on the request itself rather than in a
 * header: Claude Code opens a connection with a request carrying no credential
 * at all, and a gateway that read the token from a header could neither route
 * nor attribute it. Treating that one path as an exception would put agent
 * knowledge here, and the only two places allowed to hold any are an image and
 * the renderer.
 *
 * **Nothing downstream reads the raw URL.** It contains the token, so the log
 * line, the upstream request and every error message are built from
 * `upstreamPath` instead -- which is this function's answer, with the mount
 * and the token already removed. The request object still carries its own
 * `url`, so this is a discipline the code keeps rather than one the types
 * enforce; the logger's redaction list is the second line under it.
 *
 * This is deliberately pure. Admission is arithmetic over a signed token and a
 * clock, so it needs no database, no call to the control plane, and nothing
 * that survives a restart.
 */

export type RunAdmission =
  | {
      readonly kind: 'admitted';
      readonly executionId: string;
      readonly provider: string;
      /**
       * What the provider is being asked for, with our prefix removed. Empty
       * for a probe, which asks a provider for nothing.
       */
      readonly upstreamPath: string;
      /** When this token dies. A connection may not outlive it. */
      readonly expiresAt: Date;
      /** Frozen org BYOK credential id, present only for BYOK runs. */
      readonly byokCredentialId?: string;
    }
  | {
      readonly kind: 'refused';
      readonly reason: SimulationRunTokenRejection | 'unmounted';
    };

export function admitRun(input: {
  readonly secret: string;
  /** `req.url`: a path and query, never an absolute URL, from Node's parser. */
  readonly url: string;
  readonly now: Date;
}): RunAdmission {
  if (!input.url.startsWith(SIMULATION_RUN_TOKEN_MOUNT)) {
    return { kind: 'refused', reason: 'unmounted' };
  }
  const separator = input.url.indexOf('/', SIMULATION_RUN_TOKEN_MOUNT.length);
  // A call to `/r/<token>` with nothing after it names no provider path. It is
  // not something either agent produces, and there is nothing to forward. A
  // `GET` of it is an image's probe, which `admitProbe` answers instead.
  if (separator === -1) return { kind: 'refused', reason: 'unmounted' };

  return verified(
    input,
    input.url.slice(SIMULATION_RUN_TOKEN_MOUNT.length, separator),
    input.url.slice(separator),
  );
}

/**
 * `/r/<token>`, with or without a trailing slash, and nothing else: an image
 * asking, before it starts its agent, whether a call with this token would be
 * served. The token is checked exactly as a call's is. It asks a provider for
 * nothing, so its upstream path is empty and it is never forwarded. Any other
 * URL is not a probe.
 */
export function admitProbe(input: {
  readonly secret: string;
  /** `req.url`: a path and query, never an absolute URL, from Node's parser. */
  readonly url: string;
  readonly now: Date;
}): RunAdmission | undefined {
  if (!input.url.startsWith(SIMULATION_RUN_TOKEN_MOUNT)) return undefined;
  const rest = input.url.slice(SIMULATION_RUN_TOKEN_MOUNT.length);
  const token = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  if (token === '' || /[/?]/.test(token)) return undefined;
  return verified(input, token, '');
}

/**
 * The agent asking its developer something: `POST /r/<token>/persona`, the
 * path appended to the run's own base URL. That base ends in a provider's
 * suffix -- nothing for Anthropic and Cursor, `/v1` for OpenAI -- so both
 * spellings are this request. It goes to the control plane, never to a
 * provider, so its upstream path is empty. The token is checked exactly as a
 * call's is. Any other method or URL is not a persona question.
 */
export function admitPersona(input: {
  readonly secret: string;
  readonly method: string | undefined;
  /** `req.url`: a path and query, never an absolute URL, from Node's parser. */
  readonly url: string;
  readonly now: Date;
}): RunAdmission | undefined {
  return admitOwnPath(input, 'persona');
}

/**
 * An image reporting what its agent's turn spent, when the gateway cannot
 * read it from the provider's answer itself: `POST /r/<token>/usage`, the
 * path appended to the run's base URL, in either spelling as a persona
 * question is. Cursor's calls are its own binary protocol, so its print
 * mode's result line is the only place its usage is said. It goes to the
 * control plane, never to a provider; the token is checked exactly as a
 * call's is. Any other method or URL is not a usage report.
 */
export function admitUsage(input: {
  readonly secret: string;
  readonly method: string | undefined;
  /** `req.url`: a path and query, never an absolute URL, from Node's parser. */
  readonly url: string;
  readonly now: Date;
}): RunAdmission | undefined {
  return admitOwnPath(input, 'usage');
}

/** A `POST` to one of the gateway's own paths under the run's base URL. */
function admitOwnPath(
  input: {
    readonly secret: string;
    readonly method: string | undefined;
    readonly url: string;
    readonly now: Date;
  },
  name: 'persona' | 'usage',
): RunAdmission | undefined {
  if (input.method !== 'POST') return undefined;
  if (!input.url.startsWith(SIMULATION_RUN_TOKEN_MOUNT)) return undefined;
  const rest = input.url.slice(SIMULATION_RUN_TOKEN_MOUNT.length);
  const separator = rest.indexOf('/');
  if (separator <= 0) return undefined;
  const path = rest.slice(separator);
  if (path !== `/${name}` && path !== `/v1/${name}`) return undefined;
  return verified(input, rest.slice(0, separator), '');
}

function verified(
  input: { readonly secret: string; readonly now: Date },
  token: string,
  upstreamPath: string,
): RunAdmission {
  // The segment is used as it arrived. A token is made only of characters a
  // URL carries unchanged, so percent-decoding here would be a step that can
  // throw on input a container controls, in exchange for nothing.
  const verification = verifySimulationRunToken({
    secret: input.secret,
    token,
    now: input.now,
  });
  if (verification.kind === 'invalid') {
    return { kind: 'refused', reason: verification.reason };
  }

  return {
    kind: 'admitted',
    executionId: verification.claims.executionId,
    provider: verification.claims.provider,
    upstreamPath,
    expiresAt: verification.claims.expiresAt,
    ...(verification.claims.byokCredentialId === undefined
      ? {}
      : { byokCredentialId: verification.claims.byokCredentialId }),
  };
}
