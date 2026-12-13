import {
  maskCredentials,
  maskCredentialsDeep,
  maskRunTokensDeep,
} from '@agentrail/telemetry';
import pino, { type DestinationStream, type Logger } from 'pino';

import type { LoopObserver } from '../claim/claim-loop.js';
import { reportRunnerFailure } from './instrument.js';

// Each cause is nested with its own fields (a control plane's request id, a
// Docker error's container); Pino's default joins the causes' messages and
// drops their fields. A run token in an error's text -- an agent's output
// repeating the gateway URL -- is rewritten, here and so in Sentry Logs.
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
 * The daemon's operational log.
 *
 * Nothing ran unattended before this: `run-once` printed to a terminal
 * somebody was watching. A process that asks for work at three in the morning
 * has to say what it did, and its only reader is a log aggregator.
 *
 * **An assignment is never logged.** It carries a customer's prompt text, and
 * the container's environment carries a run token. What is logged is
 * identifiers -- a run, an attempt, a stage, an ending -- and errors, whose
 * name, message and stack are the diagnostic channel and are kept rather than
 * removed.
 */
export function createRunnerLogger(
  bindings: Readonly<Record<string, string>>,
  level: string,
  destination?: DestinationStream,
): Logger {
  const options = {
    level,
    base: bindings,
    // Belt and braces for the rule above: a payload that reaches a log by
    // accident is removed rather than printed.
    redact: {
      paths: ['promptText', 'environment', 'credential', 'assignment'],
      remove: true,
    },
    serializers: { err: serializeError },
  };
  return destination ? pino(options, destination) : pino(options);
}

/**
 * The claim loop's three channels, onto Pino and Sentry.
 *
 * Separate because they have different readers and different urgency: an
 * event is what happened; a problem is something that went wrong that
 * nothing will try again, and must never depend on anyone having asked to see
 * it, so it is logged at `error` and reported every time, with the ids of its
 * work; and one that is being retried, which the next try may put right, is
 * logged at `warn` and not reported. Collapsing them is how a container that would not stop becomes
 * invisible.
 *
 * A failure is logged with `err` so the serializer keeps the name, message,
 * stack and cause. The error object is never flattened into a string first:
 * logs are the opposite of an error envelope, and a stack is the diagnostic.
 */
export function loopObserver(logger: Logger): LoopObserver {
  return {
    event: ({ message, ...rest }) => {
      logger.info(rest, message);
    },
    problem: ({ message, ...rest }, error) => {
      logger.error({ ...rest, err: error }, message);
      reportRunnerFailure(error, rest);
    },
    retrying: ({ message, ...rest }, error) => {
      logger.warn({ ...rest, err: error }, message);
    },
  };
}
