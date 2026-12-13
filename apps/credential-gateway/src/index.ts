import { SIMULATION_RUN_TOKEN_LOCAL_SECRET } from '@agentrail/simulation-tokens';

import { composeGateway } from './composition.js';
import {
  CredentialGatewayConfigurationError,
  readCredentialGatewayConfig,
} from './config.js';
import {
  drainTelemetry,
  reportProcessFailure,
} from './observability/instrument.js';
import { createGatewayLogger } from './observability/logger.js';

/**
 * The process. It listens, forwards, and stops without cutting a turn short.
 *
 * Nothing is wired here: `composition.ts` turns configuration into parts. What
 * is left is the order they are used in and the two things a long-lived
 * process owes -- it says what it is doing, and it goes down cleanly.
 */

/** How long queued reports get to leave before the process does. */
const TELEMETRY_DRAIN_MS = 2_000;

function main(): void {
  const config = readCredentialGatewayConfig(process.env);
  // Allowed only because the environment said `local` or `test`, and reported
  // at every start all the same: a well-known signing secret is exactly the
  // thing an operator has to know is in use.
  if (config.AGENTRAIL_RUN_TOKEN_SECRET === SIMULATION_RUN_TOKEN_LOCAL_SECRET) {
    process.stderr.write(
      'credential gateway warning: AGENTRAIL_RUN_TOKEN_SECRET is the published development value, so anyone with this repository can mint a token this gateway accepts\n',
    );
  }
  const logger = createGatewayLogger(
    { environment: config.AGENTRAIL_ENVIRONMENT },
    config.AGENTRAIL_LOG_LEVEL,
  );
  const { server, usage } = composeGateway({ config, logger });

  // What lands here escaped every call's own handling: this process holds
  // the keys every run uses, and is no longer one to trust with them.
  const die = (
    operation: 'uncaught-exception' | 'unhandled-rejection',
    error: unknown,
  ): void => {
    reportProcessFailure(logger, operation, error);
    void drainTelemetry(TELEMETRY_DRAIN_MS).finally(() => process.exit(1));
  };
  process.on('uncaughtException', (error: unknown) => {
    die('uncaught-exception', error);
  });
  process.on('unhandledRejection', (reason: unknown) => {
    die('unhandled-rejection', reason);
  });

  // Both signals share one budget, and it is idempotent: a second SIGTERM
  // while draining is an operator being impatient, not a reason to abandon a
  // model's answer that nobody else has a copy of.
  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'draining calls in flight');
    const abandon = setTimeout(() => {
      logger.warn(
        {
          budgetSeconds: config.AGENTRAIL_SHUTDOWN_SECONDS,
          // Each of these ends here without its own line, which would have
          // been the only record of it.
          abandonedCalls: server.callsInFlight(),
          // And each of these is a call's spend the control plane never got.
          abandonedUsageReports: usage.pending(),
        },
        'calls were still in flight when the budget ran out',
      );
      void drainTelemetry(TELEMETRY_DRAIN_MS).finally(() => process.exit(0));
    }, config.AGENTRAIL_SHUTDOWN_SECONDS * 1000).unref();

    // A call held waiting out a provider's refusal stops waiting and
    // forwards the last answer it had; nothing else is cut short.
    server.stopHolding();
    // `close` already closes idle connections and then waits for the rest.
    // What it waits for is open WebSockets, and a run's turn can legitimately
    // hold one for minutes; the budget above is what ends those. Then what
    // the last calls spent, still on its way to the control plane.
    server.close(() => {
      void usage
        .settled()
        .then(() => {
          clearTimeout(abandon);
          logger.info('stopped');
        })
        .then(() => drainTelemetry(TELEMETRY_DRAIN_MS));
    });
  };
  process.on('SIGTERM', () => {
    stop('SIGTERM');
  });
  process.on('SIGINT', () => {
    stop('SIGINT');
  });

  // A port already in use is an operator's problem: say which setting, on
  // stderr, where a missing key is said too, then log and report it and stop.
  server.on('error', (error: NodeJS.ErrnoException) => {
    process.stderr.write(
      `the credential gateway cannot listen on AGENTRAIL_GATEWAY_PORT=${String(
        config.AGENTRAIL_GATEWAY_PORT,
      )}: ${error.code ?? error.message}\n`,
    );
    reportProcessFailure(logger, 'listen', error);
    void drainTelemetry(TELEMETRY_DRAIN_MS).finally(() => process.exit(1));
  });

  server.listen(
    config.AGENTRAIL_GATEWAY_PORT,
    config.AGENTRAIL_GATEWAY_HOST,
    () => {
      const bound = server.address();
      logger.info(
        {
          // What it is actually listening on, read back from the socket rather
          // than repeated from configuration. A configured 0 does not mean "any
          // free port": configuration turns it, like anything that is not a
          // port from 1 to 65535, into 3002.
          port: typeof bound === 'object' && bound ? bound.port : bound,
          host: config.AGENTRAIL_GATEWAY_HOST,
        },
        'holding the provider keys',
      );
    },
  );
}

try {
  main();
} catch (error: unknown) {
  // A configuration failure names the exact key and reaches stderr, because
  // nobody reads a structured log to find a missing variable -- and Sentry
  // is not started without its configuration. Anything else is a defect,
  // logged at a fixed level and reported.
  if (error instanceof CredentialGatewayConfigurationError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    reportProcessFailure(
      createGatewayLogger({ environment: 'unstarted' }, 'info'),
      'startup',
      error,
    );
    await drainTelemetry(TELEMETRY_DRAIN_MS);
  }
  process.exitCode = 1;
}
