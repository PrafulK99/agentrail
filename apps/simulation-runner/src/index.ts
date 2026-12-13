import { telemetryForProcess } from '@agentrail/telemetry';
import { pathToFileURL } from 'node:url';
import type { BlobBackends } from '@agentrail/blob-storage/construction';
// First, so Sentry is started before anything else is loaded. Deployed it is
// loaded with `--import` as well, which reaches a crash this import cannot.
import {
  drainTelemetry,
  reportProcessFailure,
  reportRunnerFailure,
  runnerIdFor,
} from './observability/instrument.js';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { SDK_SETUP_RUNNER_LOCAL_SECRET } from '@agentrail/simulation-tokens';

import { startClaimLoop } from './claim/claim-loop.js';
import { startSetupClaimLoop } from './claim/setup-claim-loop.js';
import {
  composeDaemon,
  composeSetupDaemon,
  SETUP_FOLDERS,
} from './composition.js';
import {
  fellBackToADefault,
  readRunnerConfig,
  readDaemonMode,
  readWorkPool,
  RunnerConfigurationError,
  type WorkPool,
} from './config.js';
import {
  runnerOwner,
  sweepOrphanedContainers,
} from './container/agent-container.js';
import { removeLeftSignIns } from './inspect/browser-sign-in.js';
import { createRunnerLogger, loopObserver } from './observability/logger.js';
import { installRunnerShutdown } from './shutdown.js';

/**
 * The process. It starts once and asks for work until it is told to stop.
 *
 * Nothing is wired here: `composition.ts` turns configuration into parts, and
 * what is left is the order those parts are used in and the three things a
 * long-lived process owes that a command does not -- it says what it is doing,
 * it stops without leaving a container behind, and a fault with no run to
 * belong to still reaches somebody.
 */

const TELEMETRY_DRAIN_MS = 2_000;
// Batch may count a slot as drained only after the API answered empty.
// A planned rotation or stop can leave work queued for a new job.
const SLOT_STOPPED_BEFORE_EMPTY = 75;

async function main(blobBackends: BlobBackends): Promise<void> {
  const config = readRunnerConfig(process.env);
  const mode = readDaemonMode(process.env);
  const pool = readWorkPool(process.env);
  const slot = mode.kind === 'exit-when-empty' ? mode : undefined;
  const scope =
    process.env.AGENTRAIL_WORKER_SCOPE ?? process.env.ARGUS_WORKER_SCOPE;
  // Before anything else, and on stderr: a setting that did not take effect
  // does not stop the runner, so this line is the only sign that one is not
  // what somebody set it to.
  for (const key of fellBackToADefault(process.env)) {
    process.stderr.write(
      `runner configuration warning: ${key} fell back to its default\n`,
    );
  }
  // The host's name and this process's boot id, as every report carries it.
  const runnerId = slot?.owner ?? runnerIdFor(config);
  const logger = createRunnerLogger({ runnerId }, config.AGENTRAIL_LOG_LEVEL);
  const observe = loopObserver(logger);

  // A container this runner started before it died is still running, holding
  // a credential, with nothing left that will ever collect it. Every container
  // is named for its attempt and labelled with its runner, which is what makes
  // finding them possible, and startup is the one moment at which none of this
  // runner's can be this process's. Another runner's on the same Docker are
  // live, and are left alone.
  const swept = await sweepOrphanedContainers(
    config.AGENTRAIL_DOCKER_BINARY,
    slot?.owner ?? runnerOwner(config),
    scope,
  );
  for (const container of swept.removed) {
    observe.event({ message: 'removed an orphaned container', container });
  }
  for (const problem of swept.problems) {
    observe.problem(
      {
        message: 'could not sweep orphaned containers',
        container: problem.container,
      },
      problem,
    );
  }
  // A connector inspection's browser the sweep removed leaves its sign-in's
  // folder behind: the browser's profile, signed in, and its recording.
  const signIns = await removeLeftSignIns(
    config.AGENTRAIL_RUN_ROOT,
    swept.removed,
  );
  for (const folder of signIns.removed) {
    observe.event({ message: 'removed a killed sign-in’s folder', folder });
  }
  for (const problem of signIns.problems) {
    observe.problem(
      { message: 'could not remove a killed sign-in’s folder' },
      problem,
    );
  }

  const commands = {
    command: (line: string) => {
      logger.debug({ command: line }, 'ran a command');
    },
    problem: (error: Error) => {
      const fields = 'container' in error ? { container: error.container } : {};
      logger.error({ ...fields, err: error }, 'a command failed');
      reportRunnerFailure(error, fields);
    },
  };
  const work = await composeWork(pool, {
    config,
    mode,
    scope,
    runnerId,
    observe,
    commands,
    blobBackends,
    warn: (message, error) => {
      logger.warn({ err: error }, message);
    },
    now: () => new Date(),
  });
  if (slot !== undefined && performance.now() >= slot.maxAgeMs) {
    process.exitCode = SLOT_STOPPED_BEFORE_EMPTY;
    await drainTelemetry(TELEMETRY_DRAIN_MS);
    return;
  }
  const loop = work.start();

  // Nothing below this reaches these: a run's failures are its own, and the
  // claim loop gives every attempt an error boundary. What lands here escaped
  // all of that, so the process is no longer trustworthy and must go.
  //
  // It takes its containers with it. Exiting without stopping them would leave
  // one per in-flight run -- each holding a live provider credential, each
  // writing into a directory nothing will ever collect, each running until its
  // own time budget expires. They would only be removed at the next successful
  // startup, which may never come for a host taken out of rotation. Installed
  // after the loop exists, because stopping them is the point.
  const die = (
    operation: 'uncaught-exception' | 'unhandled-rejection',
    error: unknown,
  ): void => {
    reportProcessFailure(logger, operation, error);
    // Only aborts signals, and an abort never throws: a listener that throws
    // is reported as an uncaught exception of its own.
    loop.abandonAll();
    void drainTelemetry(TELEMETRY_DRAIN_MS).finally(() => process.exit(1));
  };
  process.on('uncaughtException', (error: unknown) => {
    die('uncaught-exception', error);
  });
  process.on('unhandledRejection', (reason: unknown) => {
    die('unhandled-rejection', reason);
  });

  installRunnerShutdown({
    loop,
    budgetMs: config.AGENTRAIL_SHUTDOWN_SECONDS * 1000,
    observe,
    flush: () => drainTelemetry(TELEMETRY_DRAIN_MS),
    onExit: (code) => {
      process.exitCode =
        code === 0 && slot !== undefined && !loop.exhausted
          ? SLOT_STOPPED_BEFORE_EMPTY
          : code;
    },
  });

  observe.event({
    message: 'asking for work',
    control: config.AGENTRAIL_CONTROL_URL,
    pool,
    concurrency: work.concurrency,
    scope,
    reporting: telemetryForProcess().enabled,
  });
  const rotation =
    slot === undefined
      ? undefined
      : setTimeout(
          () => loop.stopClaiming(),
          slot.maxAgeMs - performance.now(),
        ).unref();
  try {
    await loop.stopped;
  } finally {
    clearTimeout(rotation);
  }
  if (slot !== undefined) {
    if (!loop.exhausted && !process.exitCode)
      process.exitCode = SLOT_STOPPED_BEFORE_EMPTY;
    await drainTelemetry(TELEMETRY_DRAIN_MS);
  }
}

/**
 * The pool's own loop, built from its own parts: a setup runner claims SDK
 * setup attempts alone, under its own secret, and a simulation runner none.
 */
async function composeWork(
  pool: WorkPool,
  input: Parameters<typeof composeDaemon>[0],
): Promise<{
  readonly concurrency: number;
  readonly start: () => ReturnType<typeof startClaimLoop>;
}> {
  const exitWhenEmpty = input.mode.kind === 'exit-when-empty';
  if (pool === 'simulations') {
    const dependencies = await composeDaemon(input);
    return {
      concurrency: dependencies.concurrency,
      start: () => startClaimLoop(dependencies, exitWhenEmpty),
    };
  }
  // A setup host has one slot, so whatever is under its setups folder is a
  // killed attempt's: a company's code, which nothing else will remove.
  await rm(join(input.config.AGENTRAIL_RUN_ROOT, SETUP_FOLDERS), {
    recursive: true,
    force: true,
  });
  const dependencies = await composeSetupDaemon({
    ...input,
    // Unset on a developer machine, where the setup routes take the
    // published setup secret; deployed, the job sets it.
    runnerSecret:
      (process.env.AGENTRAIL_RUNNER_SECRET ??
        process.env.ARGUS_RUNNER_SECRET) === undefined
        ? SDK_SETUP_RUNNER_LOCAL_SECRET
        : input.config.AGENTRAIL_RUNNER_SECRET,
  });
  return {
    concurrency: 1,
    start: () => startSetupClaimLoop(dependencies, exitWhenEmpty),
  };
}

export async function runRunner(
  blobBackends: BlobBackends = {},
): Promise<void> {
  await main(blobBackends).catch(async (error: unknown) => {
    // Startup: storage that will not open, a run root that cannot be created.
    // There is no logger yet in the worst case, so this builds the smallest one
    // that can say why, and the process ends non-zero rather than idling. At a
    // fixed level: it exists for when startup failed, so it cannot depend on
    // anything startup reads. Built from AGENTRAIL_LOG_LEVEL, an unusable level
    // threw here too, and the process died on a Pino error naming no setting.
    // A setting that refuses to start is also named on stderr, where
    // configuration warnings go: the key is all it says, never a value.
    if (error instanceof RunnerConfigurationError) {
      process.stderr.write(`runner configuration error: ${error.message}\n`);
    }
    reportProcessFailure(
      createRunnerLogger({ runnerId: 'unstarted' }, 'info'),
      'startup',
      error,
    );
    await drainTelemetry(TELEMETRY_DRAIN_MS);
    process.exitCode = 1;
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runRunner();
}
