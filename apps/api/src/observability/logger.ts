import pino, {
  type DestinationStream,
  type Logger,
  type LoggerOptions,
} from 'pino';

import type { ApiConfig } from '../plugins/config.js';
import { currentCorrelation } from './correlation.js';
import { maskCredentials, maskCredentialsDeep } from '@agentrail/telemetry';

// Caller-controlled payloads stay out of logs. Errors do not: name, message,
// and stack are the diagnostic channel, and are masked rather than removed.
const redactedPaths = [
  'req.headers',
  'headers.authorization',
  'authorization',
  'headers["agentrail-first-party"]',
  '["agentrail-first-party"]',
  'req.body',
  'req.query',
  'res.body',
  'request.headers',
  'request.body',
  'request.query',
];

/**
 * The current request's or job's ids, added to every line so a search by one
 * of them finds all of its work. A request's own logger already binds its id,
 * which is not written twice.
 */
function correlationFields(
  _record: object,
  _level: number,
  logger: Logger,
): object {
  const correlation = currentCorrelation();
  if (!correlation) return {};
  return 'requestId' in logger.bindings()
    ? Object.fromEntries(
        Object.entries(correlation).filter(([key]) => key !== 'requestId'),
      )
    : correlation;
}

// Each cause is nested with its own fields (a provider's request id, a
// database error's SQL state); Pino's default joins the causes' messages and
// drops their fields.
function serializeError(error: unknown): unknown {
  return error instanceof Error
    ? maskCredentialsDeep(pino.stdSerializers.errWithCause(error))
    : { type: 'UnknownError', message: maskCredentials(String(error)) };
}

export interface ProcessFailureContext {
  service: 'api';
  appEnv: ApiConfig['appEnv'];
  operation:
    | 'database-idle-client'
    | 'configuration'
    | 'instrumentation'
    | 'database-acquisition'
    | 'app-construction'
    | 'listen'
    | 'shutdown'
    | 'uncaught-exception'
    | 'unhandled-rejection';
}

export function createLogger(
  config: Pick<ApiConfig, 'appEnv'>,
  destination?: DestinationStream,
  hooks?: LoggerOptions['hooks'],
): Logger {
  if (config.appEnv === 'test') {
    return pino({ enabled: false });
  }

  const options = {
    level: config.appEnv === 'local' ? 'debug' : 'info',
    base: null,
    ...(hooks ? { hooks } : {}),
    mixin: correlationFields,
    redact: { paths: redactedPaths, remove: true },
    serializers: {
      err: serializeError,
      error: serializeError,
    },
    ...(config.appEnv === 'local' && !destination
      ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
      : {}),
  };
  return destination ? pino(options, destination) : pino(options);
}

export function logProcessFailure(
  logger: Logger,
  context: ProcessFailureContext,
  error: unknown,
): void {
  const record = {
    ...context,
    errorType: error instanceof Error ? error.name : 'UnknownError',
    // Passed raw so Pino's configured `err` serializer masks it exactly once.
    err: error,
  };
  const message = `${context.operation} failed`;

  if (context.operation === 'database-idle-client') {
    logger.error(record, message);
    return;
  }

  logger.fatal(record, message);
}
