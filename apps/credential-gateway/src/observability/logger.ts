import {
  maskCredentials,
  maskCredentialsDeep,
  maskRunTokensDeep,
} from '@agentrail/telemetry';
import pino, { type DestinationStream, type Logger } from 'pino';

// Each cause is nested with its own fields (a Node network error's code);
// Pino's default joins the causes' messages and drops their fields. A run
// token in an error's text is rewritten, here and so in Sentry Logs.
function serializeError(error: unknown): unknown {
  return error instanceof Error
    ? maskRunTokensDeep(
        maskCredentialsDeep(pino.stdSerializers.errWithCause(error)),
      )
    : maskRunTokensDeep({
        type: 'UnknownError',
        message: maskCredentials(String(error)),
      });
}

/**
 * The gateway's operational log.
 *
 * **Every provider call is recorded here, one line each:** the execution that
 * made the call, the provider, the method and path, the status, the bytes each
 * way, how long it took, and for an ordinary call what it spent. What a call
 * spent goes to the control plane, which keeps the run's total; the rest is
 * kept nowhere else.
 *
 * **A run token is never logged, and no line is ever built from a raw URL.**
 * The URL is where the token lives, so admission strips it before anything
 * else sees the request, and what is logged is the provider's own path. The
 * redaction list below is the second line of defence, not the first: a
 * credential that reaches a log has already gone wrong somewhere structural.
 */
export function createGatewayLogger(
  bindings: Readonly<Record<string, string>>,
  level: string,
  destination?: DestinationStream,
): Logger {
  const options = {
    level,
    base: bindings,
    redact: {
      paths: ['token', 'credential', 'url', 'headers', 'authorization'],
      remove: true,
    },
    serializers: { err: serializeError },
  };
  return destination ? pino(options, destination) : pino(options);
}
