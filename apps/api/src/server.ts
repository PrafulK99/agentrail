import { fileURLToPath } from 'node:url';

import type { DatabaseRuntime } from '@agentrail/db';
import type { Logger } from 'pino';

import { buildApp } from './app.js';
import { createApiDatabase } from './database.js';
import { ConfigurationError } from './errors/index.js';
import {
  createLogger,
  logProcessFailure,
  type ProcessFailureContext,
} from './observability/logger.js';
import {
  createNoopTelemetry,
  reportException,
  type Telemetry,
} from './observability/reporter.js';
import {
  getJourneyShadow,
  initializeInstrumentation,
  takeInstrumentationFailure,
} from './instrument.js';
import { loadConfig, type ApiConfig } from './plugins/config.js';
import { createShutdownHandler, ShutdownError } from './shutdown.js';

type FailureOperation = ProcessFailureContext['operation'];

type RunningApp = Awaited<ReturnType<typeof buildApp>>;

export function reportConfigurationDiagnostics(
  config: ApiConfig,
  write: (message: string) => void = (message) => process.stderr.write(message),
): void {
  for (const key of config.configurationDiagnostics ?? []) {
    // Not "safe": some of these defaults are published in this repository
    // and are only safe on a developer machine. Deployed environments are
    // refused outright for the ones where it matters.
    write(`API configuration warning: ${key} fell back to its default\n`);
  }
}

export function flushLogger(logger: Logger | undefined): Promise<void> {
  if (!logger) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    try {
      logger.flush((error) =>
        error
          ? reject(
              error instanceof Error
                ? error
                : new ShutdownError('Pino flush failed'),
            )
          : resolve(),
      );
    } catch (error) {
      reject(
        error instanceof Error ? error : new ShutdownError('Pino flush failed'),
      );
    }
  });
}

/**
 * Reads the process's configuration. Core reads its own keys; a deployment
 * that extends Core composes its own settings onto Core's here, before
 * anything starts, so Core's schema never names a deployment's keys.
 */
export type ConfigLoader = (environment: NodeJS.ProcessEnv) => ApiConfig;

export async function runServer(
  composeApp: typeof buildApp = buildApp,
  createTelemetry: (config: ApiConfig) => Telemetry = createNoopTelemetry,
  readConfig: ConfigLoader = loadConfig,
): Promise<void> {
  let config: ApiConfig | undefined;
  let logger: Logger | undefined;
  let telemetry: Telemetry = createNoopTelemetry();
  let database: DatabaseRuntime | undefined;
  let app: RunningApp | undefined;

  let stopping = false;
  let fatalReported = false;
  let shutdownFailureReported = false;

  // A signal can arrive while resources are still being acquired. Closing then
  // would race the acquisition, so shutdown waits for startup to settle first.
  // A Promise executor runs synchronously, so this placeholder is always
  // replaced before anything can await `startupSettled`. Assigning it up front
  // states that rather than asserting it away at the call site.
  let settleStartup: () => void = () => undefined;
  const startupSettled = new Promise<void>((resolve) => {
    settleStartup = resolve;
  });

  function report(operation: FailureOperation, error: unknown): void {
    if (!logger || !config) {
      if (operation === 'configuration') {
        // ConfigurationError messages are API-authored and name only the
        // offending key, so they are safe to write to stderr.
        process.stderr.write(
          error instanceof ConfigurationError
            ? `API startup failed: ${error.message}\n`
            : 'API startup failed\n',
        );
      }
      return;
    }
    try {
      logProcessFailure(
        logger,
        { service: 'api', appEnv: config.appEnv, operation },
        error,
      );
      // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: logging a process failure; the error serializer can throw on a circular error, and that must neither skip the error report below nor become a second failure
    } catch {
      // Reporting must not alter process termination.
    }
    // Never throws: it keeps a failed report from reaching the caller itself.
    reportException(telemetry, error, { statusCode: 500 });
  }

  function fail(operation: FailureOperation, error: unknown): void {
    if (fatalReported) {
      return;
    }
    fatalReported = true;
    stopping = true;
    process.exitCode = 1;
    report(operation, error);
  }

  const runShutdown = createShutdownHandler({
    closeApp: async () => {
      await startupSettled;
      // Once the app exists it owns the database through its onClose hook.
      if (app) {
        await app.close();
        return;
      }
      await database?.close();
    },
    flushTelemetry: (remainingMs) => telemetry.flush(remainingMs),
    flushLogger: () => flushLogger(logger),
  });

  async function shutdown(): Promise<void> {
    try {
      await runShutdown();
    } catch (error) {
      process.exitCode = 1;
      if (!shutdownFailureReported) {
        shutdownFailureReported = true;
        report('shutdown', error);
      }
    }
  }

  process.once('SIGINT', () => {
    stopping = true;
    void shutdown();
  });
  process.once('SIGTERM', () => {
    stopping = true;
    void shutdown();
  });
  process.once('uncaughtException', (error) => {
    fail('uncaught-exception', error);
    void shutdown();
  });
  process.once('unhandledRejection', (reason) => {
    fail('unhandled-rejection', reason);
    void shutdown();
  });

  let operation: FailureOperation = 'configuration';
  /* eslint-disable @typescript-eslint/no-unnecessary-condition --
     `stopping` is set by the SIGINT, SIGTERM, uncaughtException, and
     unhandledRejection handlers registered above, and by `fail`. Control-flow
     analysis cannot see a handler run between two `await` points, so it
     narrows the flag to `false` at every check below and reports each one as
     dead. They are not: without them a signal arriving mid-startup would let
     this sequence go on to bind a port the shutdown it triggered is already
     tearing down. */
  try {
    config = readConfig(process.env);
    reportConfigurationDiagnostics(config);
    const shadow = getJourneyShadow();
    logger = createLogger(config, undefined, shadow?.loggerHooks);

    operation = 'instrumentation';
    const instrumentationFailure = takeInstrumentationFailure();
    if (instrumentationFailure) {
      // Rethrowing an unknown value is not allowed, and this is already the
      // terminal outcome for the process.
      fail('instrumentation', instrumentationFailure);
      return;
    }
    telemetry = createTelemetry(config);
    if (stopping) return;

    operation = 'database-acquisition';
    database = createApiDatabase(config, (error) => {
      report('database-idle-client', error);
    });
    if (stopping) return;

    operation = 'app-construction';
    app = await composeApp({
      config,
      database,
      logger,
      telemetry,
      ...(shadow ? { shadowJourneyRecorder: shadow.recorder } : {}),
    });
    if (stopping) return;

    operation = 'listen';
    await app.listen({ host: config.host, port: config.port });
    if (stopping) return;

    logger.info(
      { service: 'api', appEnv: config.appEnv, operation: 'startup' },
      'API listening',
    );
  } catch (error) {
    if (!stopping) {
      fail(operation, error);
    }
  } finally {
    settleStartup();
    if (stopping) {
      await shutdown();
    }
  }
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await initializeInstrumentation();
  await runServer();
}
