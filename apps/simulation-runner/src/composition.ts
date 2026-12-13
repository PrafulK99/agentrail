import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import {
  storageProfileId,
  type BlobStoreConfiguration,
} from '@agentrail/blob-storage/construction';
import {
  createBlobStore,
  type BlobBackends,
} from '@agentrail/blob-storage/construction';

import {
  createContainerRuntime,
  createPreparedImageBuilder,
  createSetupContainers,
  type ContainerObserver,
  type ContainerRuntime,
  type PreparedImageBuilder,
  runnerOwner,
} from './container/agent-container.js';
import type {
  ClaimLoopDependencies,
  LoopObserver,
} from './claim/claim-loop.js';
import { createControlClient } from './claim/control-client.js';
import { setupAttempt } from './claim/setup-attempt.js';
import {
  SETUP_HEARTBEAT_MS,
  type SetupLoopDependencies,
} from './claim/setup-claim-loop.js';
import { createSetupControlClient } from './claim/setup-control-client.js';
import {
  MachineAddressError,
  readMachineAddress,
} from './claim/machine-address.js';
import { prepareAttempt } from './claim/preparation-attempt.js';
import { inspectionAttempt } from './claim/inspection-attempt.js';
import { probeAttempt } from './claim/probe-attempt.js';
import { createBrowserSignIn } from './inspect/browser-sign-in.js';
import { publicFetch } from './inspect/public-fetch.js';
import { runAttempt } from './claim/run-attempt.js';
import type {
  RunDependencies,
  RunRecordDestinations,
} from './execution/execute-run.js';
import type { RunWorkspace } from './execution/run-workspace.js';
import { readImageNotes } from './record/image-notes.js';
import type { PreparationSteps } from './prepare/prepare-repository.js';
import {
  cloneRepository,
  createGitCommand,
  resolveRevision,
} from './source/repository-checkout.js';
import {
  LIVE_LOG_MINUTE_MS,
  LiveLogWriteError,
  openLiveLog,
} from './record/live-log.js';
import { createRecordWriter } from './record/record-writer.js';
import { archiveWorkspace } from './record/workspace-archive.js';
import { revokeCloneToken } from './setup/revoke-clone-token.js';
import {
  type readDaemonMode,
  RunnerConfigurationError,
  type RunnerConfig,
} from './config.js';

/**
 * Builds every part once, from configuration. Nothing below this file reads
 * the environment or decides where anything is written, which is what lets the
 * same `executeRun` store its record on a developer's disk and in the deployed
 * bucket.
 *
 * Two entry points, one set of parts. `composeRunner` is what a single run
 * needs and is shared; `composeDaemon` adds what a long-lived process needs on
 * top of it. Both live here so that no caller assembles its own wiring -- a
 * process that builds half its dependencies in its entry file has two places
 * where a setting is decided, and the second one is always the one nobody
 * remembers to change.
 */
export interface RunnerParts {
  readonly container: ContainerRuntime;
  /**
   * Everything a run needs except the three things that belong to one run:
   * the stage callback, the signal saying the attempt is no longer ours, and
   * the one saying this host is stopping.
   */
  readonly runDependencies: Omit<
    RunDependencies,
    'onStage' | 'abandoned' | 'stopping'
  >;
  /**
   * Everything a preparation needs except what decides whether to build and
   * where the image goes, which are the caller's: the daemon asks the control
   * plane and pushes, `run-once` builds and keeps the image here.
   */
  readonly preparationSteps: PreparationSteps;
  readonly builder: PreparedImageBuilder;
  /**
   * Removes a run's live log once its ending is accepted. Only the deployed
   * bucket can delete; on this disk the files stay.
   */
  readonly removeLiveFiles:
    ((keys: readonly string[]) => Promise<void>) | undefined;
}

export async function composeRunner(
  config: RunnerConfig,
  observe: ContainerObserver,
  daemon?: {
    readonly mode: ReturnType<typeof readDaemonMode>;
    readonly scope: string | undefined;
  },
  blobBackends: BlobBackends = {},
): Promise<RunnerParts> {
  const slot =
    daemon?.mode.kind === 'exit-when-empty' ? daemon.mode : undefined;
  const container = createContainerRuntime(
    config.AGENTRAIL_DOCKER_BINARY,
    observe,
    slot?.owner ?? runnerOwner(config),
    config.AGENTRAIL_RUN_EXTRA_HOSTS,
    config.AGENTRAIL_GATEWAY_ALB_CIDRS,
    { scope: daemon?.scope, slice: slot?.slice },
  );
  const builder = createPreparedImageBuilder(
    config.AGENTRAIL_DOCKER_BINARY,
    observe,
    slot,
  );
  const git = createGitCommand(config.AGENTRAIL_GIT_BINARY, observe);

  const { store, removeLiveFiles } = await openRecordStore(
    recordStore(config),
    blobBackends,
  );
  if (config.AGENTRAIL_RECORD_BUCKET !== undefined) await canReadBucket(store);

  return {
    container,
    builder,
    preparationSteps: {
      runRoot: config.AGENTRAIL_RUN_ROOT,
      resolveRevision: (request) => resolveRevision(git, request),
      cloneRepository: (request, into, signal) =>
        cloneRepository(git, request, into, signal),
      pullBaseImage: (image) => builder.pull(image),
      buildImage: (request, signal) => builder.build(request, signal),
    },
    runDependencies: {
      runRoot: config.AGENTRAIL_RUN_ROOT,
      container,
      openRecord: openRecordInWorkspace,
      readImageNotes,
      archiveWorkspace,
      storeRecord: createRecordWriter(store),
      // The overlay is in the record bucket beside the records (runtime LLD 14).
      readOverlay: (key, into) => readOverlay(store, key, into),
      browserImage: config.AGENTRAIL_BROWSER_IMAGE,
      openLiveLog: (prefix) =>
        openLiveLog({
          store,
          prefix,
          intervalMs: config.AGENTRAIL_LIVE_LOG_SECONDS * 1000,
          minuteMs: LIVE_LOG_MINUTE_MS,
          now: () => Date.now(),
          // Never the run's problem: the record is the run's own folder.
          onProblem: (error) => {
            observe.problem(
              new LiveLogWriteError(
                `writing a file of the live log failed: ${
                  error instanceof Error ? error.message : String(error)
                }`,
                { cause: error },
              ),
            );
          },
        }),
      stopGraceSeconds: config.AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS,
      now: () => new Date(),
    },
    removeLiveFiles,
  };
}

/**
 * The record store, and with the deployed bucket the means to remove a run's
 * live log; the local folder store cannot delete.
 */
async function openRecordStore(
  destination: BlobStoreConfiguration,
  blobBackends: BlobBackends = {},
): Promise<{
  store: BlobStore;
  removeLiveFiles: RunnerParts['removeLiveFiles'];
}> {
  if (destination.backend === 's3-compatible') {
    const store = await createBlobStore(destination, blobBackends);
    return {
      store,
      removeLiveFiles: (keys) => store.delete(keys.map((key) => blobKey(key))),
    };
  }
  return {
    store: await createBlobStore(destination, blobBackends),
    removeLiveFiles: undefined,
  };
}

/**
 * Where the record is stored: the deployed bucket when the stack names one,
 * this disk otherwise.
 */
function recordStore(config: RunnerConfig): BlobStoreConfiguration {
  const profileId = storageProfileId(config.AGENTRAIL_RECORD_STORAGE_PROFILE);

  if (config.AGENTRAIL_RECORD_BUCKET === undefined) {
    // The store creates and owns its own root: it insists the directory is a
    // real one, owned by this process and readable by nobody else, and
    // creating it here first would hand it one that is not.
    return {
      backend: 'filesystem',
      profileId,
      rootDirectory: config.AGENTRAIL_RECORD_ROOT,
    };
  }
  if (config.AGENTRAIL_RECORD_REGION === undefined) {
    throw new RunnerConfigurationError(
      'AGENTRAIL_RECORD_BUCKET is set, so AGENTRAIL_RECORD_REGION has to be too',
    );
  }
  // No credential here: the AWS SDK uses this host's own role.
  return {
    backend: 's3-compatible',
    profileId,
    bucket: config.AGENTRAIL_RECORD_BUCKET,
    region: config.AGENTRAIL_RECORD_REGION,
  };
}

/**
 * Asked once, before any work is taken, because a run whose record cannot be
 * stored is an agent run -- and its provider spend -- for nothing. Building
 * an S3 store makes no call, so a bucket this host cannot use (no
 * credentials, no permission, the wrong region) would otherwise show only
 * after the first agent had finished, and again after every run that
 * followed. So one key nothing writes is looked up: absent is the healthy
 * answer, and anything else stops the runner before it claims a run.
 */
async function canReadBucket(store: BlobStore): Promise<void> {
  try {
    await store.inspect({
      storageProfileId: store.profileId,
      blobKey: blobKey('records/.startup-check'),
    });
  } catch (error: unknown) {
    throw new RunnerConfigurationError(
      `the record bucket cannot be read with this host's role, so no run is taken; check AGENTRAIL_RECORD_BUCKET and AGENTRAIL_RECORD_REGION: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * The stream and the error output are written to the run's own directory as
 * they arrive, and read back from there when the run ends.
 *
 * They are not written straight into storage, and cannot be: a create is
 * accepted only against the digest and byte count of what is being written,
 * and neither is knowable until the agent has stopped producing. Writing to
 * the disk that already holds the run is also what makes a killed run keep its
 * record for nothing -- no flush protocol, no sealing step.
 */
function openRecordInWorkspace(
  workspace: RunWorkspace,
): Promise<RunRecordDestinations> {
  return Promise.resolve({
    events: createWriteStream(join(workspace.root, 'stream.jsonl')),
    errors: createWriteStream(join(workspace.root, 'stderr.log')),
    network: createWriteStream(join(workspace.root, 'network.jsonl')),
    setup: () => createWriteStream(join(workspace.root, 'setup.jsonl')),
    stateRead: () => createWriteStream(join(workspace.root, 'state-read.json')),
  });
}

/** The overlay tar at `key`, copied whole to `into` on this host. */
async function readOverlay(
  store: BlobStore,
  key: string,
  into: string,
): Promise<void> {
  const body = await store.read({
    storageProfileId: store.profileId,
    blobKey: blobKey(key),
  });
  await pipeline(Readable.from(body), createWriteStream(into));
}

/**
 * What the daemon needs: the parts a run needs, plus a way to reach the
 * control plane and how long to wait between tries.
 *
 * The boot id is passed in rather than minted here because it identifies this
 * *process*, and a factory that quietly invented an identity would make two
 * calls in one process produce two hosts.
 */
export async function composeDaemon(input: {
  readonly config: RunnerConfig;
  readonly mode: ReturnType<typeof readDaemonMode>;
  readonly scope: string | undefined;
  readonly runnerId: string;
  readonly observe: LoopObserver;
  readonly commands: ContainerObserver;
  readonly blobBackends?: BlobBackends;
  /** Something a person should see that neither stops nor fails anything. */
  readonly warn: (message: string, error?: unknown) => void;
  readonly now: () => Date;
}): Promise<ClaimLoopDependencies> {
  const { config } = input;
  // Any runner that asks for work may be handed a repository to build, so a
  // daemon that could not build one does not start. `run-once` builds on its
  // own local base and pushes nothing, so it needs neither.
  const { AGENTRAIL_RUN_BASE_IMAGE: baseImage } = config;
  const { AGENTRAIL_PREPARED_IMAGE_REPOSITORY: imageRepository } = config;
  if (baseImage === undefined || imageRepository === undefined) {
    throw new RunnerConfigurationError(
      `${[
        baseImage === undefined ? 'AGENTRAIL_RUN_BASE_IMAGE' : undefined,
        imageRepository === undefined
          ? 'AGENTRAIL_PREPARED_IMAGE_REPOSITORY'
          : undefined,
      ]
        .filter((name) => name !== undefined)
        .join(
          ' and ',
        )} must be set: every runner is handed repositories to build`,
    );
  }
  const { runDependencies, preparationSteps, builder, removeLiveFiles } =
    await composeRunner(config, input.commands, input, input.blobBackends);
  const control = createControlClient({
    baseUrl: config.AGENTRAIL_CONTROL_URL,
    requestTimeoutMs: config.AGENTRAIL_CONTROL_TIMEOUT_MS,
    runnerSecret: config.AGENTRAIL_RUNNER_SECRET,
    runnerId: input.runnerId,
  });
  const egressAddress = await readMachineAddress({ warn: input.warn });
  if (input.mode.kind === 'exit-when-empty' && egressAddress === null) {
    throw new MachineAddressError(
      'A Batch runner must have a public IPv4 address to attribute its captured requests.',
    );
  }

  return {
    runnerId: input.runnerId,
    egressAddress,
    concurrency:
      input.mode.kind === 'service' ? config.AGENTRAIL_RUN_CONCURRENCY : 1,
    heartbeatMs: config.AGENTRAIL_HEARTBEAT_SECONDS * 1000,
    idlePollMs: config.AGENTRAIL_IDLE_POLL_SECONDS * 1000,
    control,
    observe: input.observe,
    // Cancellable, so a shutdown does not wait out an idle poll.
    wait: cancellableWait,
    attempt: (assignment, hooks) =>
      runAttempt(
        {
          runnerId: input.runnerId,
          control,
          dependencies: runDependencies,
          observe: input.observe,
          removeLiveFiles,
          reportBackoffMs: config.AGENTRAIL_REPORT_BACKOFF_MS,
          wait: cancellableWait,
          now: input.now,
        },
        assignment,
        hooks,
      ),
    prepare: (preparation) =>
      prepareAttempt(
        {
          runnerId: input.runnerId,
          control,
          steps: preparationSteps,
          baseImage,
          imageRepository,
          push: (request, signal) => builder.push(request, signal),
          observe: input.observe,
          reportBackoffMs: config.AGENTRAIL_REPORT_BACKOFF_MS,
          wait: cancellableWait,
        },
        preparation,
      ),
    probe: (probe) =>
      probeAttempt(
        {
          runnerId: input.runnerId,
          control,
          probe: {
            container: runDependencies.container,
            runRoot: runDependencies.runRoot,
            stopGraceSeconds: runDependencies.stopGraceSeconds,
          },
          observe: input.observe,
          reportBackoffMs: config.AGENTRAIL_REPORT_BACKOFF_MS,
          wait: cancellableWait,
        },
        probe,
      ),
    // An inspection signs in with a browser: a host deployed with no browser
    // image says it runs none, and is handed none.
    inspect:
      config.AGENTRAIL_BROWSER_IMAGE === undefined
        ? undefined
        : (() => {
            const signIn = createBrowserSignIn({
              container: runDependencies.container,
              browserImage: config.AGENTRAIL_BROWSER_IMAGE,
              runRoot: runDependencies.runRoot,
              stopGraceSeconds: runDependencies.stopGraceSeconds,
              persona: (inspectionId, page) =>
                control.inspectionPersona(inspectionId, page),
            });
            // Every request an inspection makes reaches public addresses only.
            const { fetch } = publicFetch();
            return (inspection) =>
              inspectionAttempt(
                {
                  runnerId: input.runnerId,
                  control,
                  inspect: { fetch, signIn },
                  observe: input.observe,
                  reportBackoffMs: config.AGENTRAIL_REPORT_BACKOFF_MS,
                  wait: cancellableWait,
                },
                inspection,
              );
          })(),
  };
}

/**
 * What the setup pool's daemon needs (`AGENTRAIL_WORK_POOL=sdk_setup`): the
 * container runtime, the record store, the setup routes' client, and how one
 * attempt runs. Apart from `composeDaemon`, because a setup host builds no
 * prepared repository, inspects no connector and starts no browser, so it
 * needs no base image, prepared image repository or browser image.
 *
 * Its host role may write and read `setup-records/` and nothing else in the
 * bucket, with no listing, so S3 answers 403 for a key that is not there and
 * `canReadBucket`'s look-up would stop every setup job at its start. A setup
 * runner checks what it needs instead: that it can store an object there.
 */
export async function composeSetupDaemon(input: {
  readonly config: RunnerConfig;
  readonly mode: ReturnType<typeof readDaemonMode>;
  readonly scope: string | undefined;
  readonly runnerId: string;
  /**
   * `SDK_SETUP_RUNNER_SECRET`, the setup routes' own: the simulation
   * routes refuse it, and a setup host is never given theirs.
   */
  readonly runnerSecret: string;
  readonly observe: LoopObserver;
  readonly commands: ContainerObserver;
  readonly blobBackends?: BlobBackends;
  readonly now: () => Date;
}): Promise<SetupLoopDependencies> {
  const { config } = input;
  // The setup proxy reaches the gateway through its load balancer alone.
  if (config.AGENTRAIL_GATEWAY_ALB_CIDRS === undefined) {
    throw new RunnerConfigurationError(
      'AGENTRAIL_GATEWAY_ALB_CIDRS must be set: an SDK setup reaches the credential gateway through its load balancer alone',
    );
  }
  const slot = input.mode.kind === 'exit-when-empty' ? input.mode : undefined;
  const owner = slot?.owner ?? runnerOwner(config);
  const placement = { scope: input.scope, slice: slot?.slice };
  const { store } = await openRecordStore(
    recordStore(config),
    input.blobBackends,
  );
  if (config.AGENTRAIL_RECORD_BUCKET !== undefined) {
    await canWriteSetupRecords(store, input.runnerId, input.now);
  }
  const control = createSetupControlClient({
    baseUrl: config.AGENTRAIL_CONTROL_URL,
    requestTimeoutMs: config.AGENTRAIL_CONTROL_TIMEOUT_MS,
    runnerSecret: input.runnerSecret,
    runnerId: input.runnerId,
  });
  return {
    runnerId: input.runnerId,
    control,
    heartbeatMs: SETUP_HEARTBEAT_MS,
    idlePollMs: config.AGENTRAIL_IDLE_POLL_SECONDS * 1000,
    observe: input.observe,
    wait: cancellableWait,
    attempt: (assignment) =>
      setupAttempt(
        {
          runnerId: input.runnerId,
          control,
          setup: {
            setupRoot: join(config.AGENTRAIL_RUN_ROOT, SETUP_FOLDERS),
            container: createContainerRuntime(
              config.AGENTRAIL_DOCKER_BINARY,
              input.commands,
              owner,
              config.AGENTRAIL_RUN_EXTRA_HOSTS,
              config.AGENTRAIL_GATEWAY_ALB_CIDRS,
              placement,
            ),
            setupContainers: createSetupContainers(
              config.AGENTRAIL_DOCKER_BINARY,
              input.commands,
              owner,
              placement,
            ),
            store,
            revokeCloneToken: (clone) =>
              revokeCloneToken(clone, (error) => {
                input.commands.problem(error);
              }),
            noNewPrivileges: config.AGENTRAIL_SDK_SETUP_NO_NEW_PRIVILEGES,
            stopGraceSeconds: config.AGENTRAIL_CONTAINER_STOP_GRACE_SECONDS,
            now: input.now,
          },
          observe: input.observe,
          reportBackoffMs: config.AGENTRAIL_REPORT_BACKOFF_MS,
          wait: cancellableWait,
          now: input.now,
        },
        assignment,
      ),
  };
}

/** Each setup attempt's folder is under this, in the run root. */
export const SETUP_FOLDERS = 'setups';

/**
 * Asked once, before any attempt is taken, for the reason `canReadBucket`
 * is: an attempt whose output cannot be stored is an agent's run, and its
 * spend, for nothing. One small object is stored under the attempt folders'
 * prefix, which the bucket's own rule expires with them.
 */
async function canWriteSetupRecords(
  store: BlobStore,
  runnerId: string,
  now: () => Date,
): Promise<void> {
  const body = Buffer.from(`${now().toISOString()}\n`);
  try {
    await store.create({
      blobKey: blobKey(`setup-records/runner-starts/${runnerId}`),
      body: Readable.from([body]),
      integrity: blobIntegrity({
        sha256: createHash('sha256').update(body).digest('hex'),
        byteCount: BigInt(body.length),
      }),
      mediaType: 'text/plain',
    });
  } catch (error: unknown) {
    throw new RunnerConfigurationError(
      `the record bucket's setup-records/ cannot be written with this host's role, so no setup attempt is taken; check AGENTRAIL_RECORD_BUCKET and AGENTRAIL_RECORD_REGION: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * Waits `ms`, or until `signal` aborts. An aborted wait is the wait ending
 * early, not a failure, so the abort is the one rejection caught.
 */
async function cancellableWait(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') return;
    throw error;
  }
}
