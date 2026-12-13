import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

import type { BlobStore } from '@agentrail/blob-storage';
import {
  SDK_SETUP_AGENT_REPORT_PATH,
  SDK_SETUP_CHANGES_PER_COMMIT_MAX,
  SDK_SETUP_COMMITS_FILE,
  SDK_SETUP_COMMITS_MAX,
  SDK_SETUP_FILE_MAX_BYTES,
  SDK_SETUP_FILES_FOLDER,
  SIMULATION_PROJECT_FOLDER,
  type SdkSetupRunnerReport,
  type SimulationGatewayAddress,
} from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';

import {
  COLLECT_FOLDER,
  type ContainerExit,
  type ContainerRuntime,
  type RunNetworks,
  type SetupContainers,
  type StartedContainer,
  setupBridgeNames,
} from '../container/agent-container.js';
import {
  discard,
  endedWords,
  finishContainer,
  waitForFirstLine,
} from '../execution/execute-run.js';
import {
  createRunWorkspace,
  writeBaseCommit,
  type RunWorkspace,
} from '../execution/run-workspace.js';
import {
  eventEnvelopeStream,
  type PhaseTimes,
} from '../record/event-stream.js';
import { secretsIn } from '../record/found-secrets.js';
import { readImageNotes } from '../record/image-notes.js';
import { COLLECTOR_FILE } from './collect-commits.js';
import { CloneRevokeError } from './revoke-clone-token.js';
import {
  readAgentReport,
  readCollected,
  storeSetupRecord,
  type SetupRecordFile,
} from './setup-output.js';

/**
 * One SDK setup attempt on this host, in order: its folders and networks; the clone, in a one-shot
 * container on the outside network, whose read token is revoked however the
 * clone ended; the run proxy in its setup mode; the agent, with the
 * instructions, its run token and nothing else, until it exits or its time is
 * up; the agent's commits collected in a container of their own; and what the
 * publish reads, masked and stored under the attempt's record prefix.
 *
 * As `executeRun` does, it returns an ending and never throws: every failure
 * is caught where it happens and becomes an ending, with what really happened
 * as a named error in `failures`. Whether the agent's output is usable is the
 * API's to decide; this says only how the container ended.
 */

export interface SetupRequest {
  readonly attemptId: string;
  /** Contents read on one repository, for the clone only. */
  readonly clone: {
    readonly url: string;
    readonly ref: string;
    readonly token: string;
    readonly revokeUrl: string;
  };
  /** Handed to the agent as its prompt, as they are. */
  readonly instructions: string;
  /** The only names the agent may reach over TLS beside the gateway. */
  readonly allowedHosts: readonly string[];
  readonly image: string;
  readonly model: string;
  /** Set in the agent's container verbatim: the run token and the gateway. */
  readonly environment: Readonly<Record<string, string>>;
  readonly gateway: SimulationGatewayAddress;
  readonly timeBudgetSeconds: number;
  /** When the run token dies: the agent is stopped then, at the latest. */
  readonly credentialExpiresAt: Date;
  /** `setup-records/<attempt>/`. */
  readonly recordPrefix: string;
  /** What no stored byte may hold: the run token. */
  readonly secretValues: readonly string[];
}

export interface SetupDependencies {
  /** Where each attempt's folder is made: `<AGENTRAIL_RUN_ROOT>/setups`. */
  readonly setupRoot: string;
  readonly container: ContainerRuntime;
  readonly setupContainers: SetupContainers;
  readonly store: BlobStore;
  /** Gives up the clone's read token and reports a refusal. */
  readonly revokeCloneToken: (clone: SetupRequest['clone']) => Promise<void>;
  /** `--security-opt no-new-privileges` on the agent (HLD Q10). */
  readonly noNewPrivileges: boolean;
  readonly stopGraceSeconds: number;
  readonly now: () => Date;
  /** The lease moved on: stop, and store and send nothing. */
  readonly abandoned: AbortSignal;
  /** This host is stopping: stop, store what there is, and end `interrupted`. */
  readonly stopping: AbortSignal;
}

/** What the report route is sent, less who sends it and when. */
export type SetupEnding =
  | Pick<
      Extract<SdkSetupRunnerReport, { ending: 'finished' }>,
      'ending' | 'baseCommit' | 'report'
    >
  | Pick<Exclude<SdkSetupRunnerReport, { ending: 'finished' }>, 'ending'>;

export interface SetupResult {
  /** Absent when the attempt is no longer this host's: nothing is sent. */
  readonly ending: SetupEnding | undefined;
  /** What went wrong on our side, in the words of what refused. */
  readonly failures: readonly Error[];
  /** Worth a line, never a report: what the agent left that is not used. */
  readonly notes: readonly string[];
}

/** Preparing the attempt failed: its folders, image, networks or proxy. */
export class SetupStartError extends Error {
  override readonly name = 'SetupStartError';
}

/** git refused the clone: the repository, its branch or the token. */
export class SetupCloneError extends Error {
  override readonly name = 'SetupCloneError';
}

/** Something of ours ended the attempt after the agent had started. */
export class SetupInterruptedError extends Error {
  override readonly name = 'SetupInterruptedError';
}

/** What the attempt left could not all be stored. */
export class SetupRecordError extends Error {
  override readonly name = 'SetupRecordError';
}

/** The transcript's files, under the record prefix. */
const TRANSCRIPT = [
  { file: 'stream.jsonl', mediaType: 'application/x-ndjson' },
  { file: 'stderr.log', mediaType: 'text/plain' },
  { file: 'network.jsonl', mediaType: 'application/x-ndjson' },
] as const;

/** Where the collector writes on this host, inside the attempt's folder. */
const COLLECTED = 'collected';
const COLLECT_TIMEOUT_MS = 120_000;

/** What stopped the agent, when we did. The first reason wins. */
type StopReason = 'budget' | 'shutdown' | 'proxy';

/** What an attempt started and must not leave behind, last started last. */
interface Started {
  readonly containers: string[];
  readonly networks: string[];
}

/** Everything the agent starts beside: its folders, the clone, the proxy. */
interface Ready {
  readonly workspace: RunWorkspace;
  readonly networks: RunNetworks;
  readonly baseCommit: string;
  readonly gitConfig: Buffer;
  readonly proxy: StartedContainer;
  readonly proxyName: string;
  /** Settles once the proxy's lines are written to the end. */
  readonly recorded: Promise<unknown>;
  /** The proxy's address on the run network: the agent's DNS server. */
  readonly dns: string;
  readonly phases: PhaseTimes;
}

/** How the agent's container ended, from this host's side. */
interface Ran {
  readonly exit: ContainerExit;
  readonly agent: StartedContainer;
  readonly proxyExit: ContainerExit;
  readonly stopped: StopReason | undefined;
}

type Step<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'ended'; readonly result: SetupResult };

export async function executeSetup(
  deps: SetupDependencies,
  request: SetupRequest,
): Promise<SetupResult> {
  const revocationFailures: Error[] = [];
  let revocation: Promise<void> | undefined;
  const revokeOnce = (): Promise<void> =>
    (revocation ??= Promise.resolve()
      .then(() => deps.revokeCloneToken(request.clone))
      .catch((error: unknown) => {
        revocationFailures.push(
          new CloneRevokeError(
            `revoking the clone's read token failed: ${describe(error)}`,
            { cause: error },
          ),
        );
      }));
  const result = await runSetup(deps, request, revokeOnce).finally(revokeOnce);
  return { ...result, failures: [...result.failures, ...revocationFailures] };
}

async function runSetup(
  deps: SetupDependencies,
  request: SetupRequest,
  revokeOnce: () => Promise<void>,
): Promise<SetupResult> {
  const started: Started = { containers: [], networks: [] };
  const recordingProblems: string[] = [];
  try {
    const ready = await prepare(
      deps,
      request,
      started,
      recordingProblems,
      revokeOnce,
    );
    if (ready.kind === 'ended') {
      await tearDown(deps, started);
      return ready.result;
    }
    const ran = await runAgent(deps, request, ready.value, started);
    if (ran.kind === 'ended') {
      await tearDown(deps, started);
      await ready.value.recorded;
      return ran.result;
    }
    return await finish(
      deps,
      request,
      ready.value,
      ran.value,
      started,
      recordingProblems,
    );
  } catch (error: unknown) {
    // Nothing escapes, as in `executeRun`: an injected seam can throw
    // rather than reject, and the agent may have started.
    await tearDown(deps, started);
    return {
      ending: deps.abandoned.aborted ? undefined : { ending: 'interrupted' },
      failures: [
        new SetupInterruptedError(
          `running the setup attempt failed: ${describe(error)}`,
          { cause: error },
        ),
      ],
      notes: [],
    };
  }
}

/** Stops and removes what was started, last first, then the networks. */
async function tearDown(
  deps: SetupDependencies,
  started: Started,
): Promise<void> {
  for (const name of [...started.containers].reverse()) {
    await deps.container.stop(name, deps.stopGraceSeconds);
    await deps.container.remove(name);
  }
  started.containers.length = 0;
  await deps.container.removeNetworks(started.networks);
  started.networks.length = 0;
}

/** An attempt that ends before or without its agent, with what ended it. */
function ended(
  deps: SetupDependencies,
  ending: Exclude<SetupEnding['ending'], 'finished'>,
  failure?: Error,
): { readonly kind: 'ended'; readonly result: SetupResult } {
  return {
    kind: 'ended',
    result: {
      // An attempt that is no longer this host's sends nothing.
      ending: deps.abandoned.aborted ? undefined : { ending },
      failures: failure === undefined ? [] : [failure],
      notes: [],
    },
  };
}

function couldNotStart(
  deps: SetupDependencies,
  message: string,
  cause?: unknown,
): { readonly kind: 'ended'; readonly result: SetupResult } {
  return ended(
    deps,
    'could_not_start',
    new SetupStartError(message, { cause }),
  );
}

function endedEarly(deps: SetupDependencies): boolean {
  return deps.abandoned.aborted || deps.stopping.aborted;
}

/** The attempt's folders, image and named networks, then the clone and proxy. */
async function prepare(
  deps: SetupDependencies,
  request: SetupRequest,
  started: Started,
  recordingProblems: string[],
  revokeOnce: () => Promise<void>,
): Promise<Step<Ready>> {
  const name = containerName(request);
  let workspace: RunWorkspace;
  try {
    workspace = await createRunWorkspace(deps.setupRoot, request.attemptId, {
      promptText: request.instructions,
      model: request.model,
      mcpConfig: undefined,
    });
  } catch (error: unknown) {
    return couldNotStart(
      deps,
      `preparing the setup's folders failed: ${describe(error)}`,
      error,
    );
  }
  // Before the clone, so a cold host's pull spends none of the clone token's
  // hour and none of the agent's time.
  const image = await deps.container.ensureImage(request.image);
  if (image.kind === 'unavailable') {
    return couldNotStart(
      deps,
      `pulling the setup image ${request.image} failed: ${image.dockerError}`,
    );
  }
  if (endedEarly(deps)) return ended(deps, 'interrupted');
  // Named bridges, so the host's firewall applies to everything below.
  const created = await deps.container.createRunNetworks({
    run: `${name}-network`,
    outside: `${name}-outside`,
    bridges: setupBridgeNames(request.attemptId),
  });
  if (created.kind === 'failed') {
    return couldNotStart(
      deps,
      `creating the setup's networks failed: ${created.dockerError}`,
    );
  }
  const { networks } = created;
  started.networks.push(networks.run.name, networks.outside.name);

  if (endedEarly(deps)) return ended(deps, 'interrupted');
  const cloned = await cloneRepository(
    deps,
    request,
    workspace,
    networks,
    revokeOnce,
  );
  if (cloned.kind === 'ended') return cloned;
  const proxy = await startSetupProxy(
    deps,
    request,
    workspace,
    networks,
    started,
    recordingProblems,
  );
  if (proxy.kind === 'ended') return proxy;
  return {
    kind: 'done',
    value: {
      workspace,
      networks,
      ...cloned.value,
      ...proxy.value,
    },
  };
}

/**
 * The clone, in its one-shot container on the outside network, then the
 * read token given up whatever happened to it: it never reaches the agent's
 * container, and is worth nothing once revoked.
 */
async function cloneRepository(
  deps: SetupDependencies,
  request: SetupRequest,
  workspace: RunWorkspace,
  networks: RunNetworks,
  revokeOnce: () => Promise<void>,
): Promise<Step<Pick<Ready, 'baseCommit' | 'gitConfig'>>> {
  let cloned;
  try {
    cloned = await deps.setupContainers.clone({
      name: `${containerName(request)}-clone`,
      image: request.image,
      network: networks.outside.name,
      workspaceDir: workspace.code,
      url: request.clone.url,
      ref: request.clone.ref,
      token: request.clone.token,
      stop: AbortSignal.any([deps.abandoned, deps.stopping]),
    });
  } finally {
    await revokeOnce();
  }
  if (endedEarly(deps)) return ended(deps, 'interrupted');
  if (cloned.kind === 'refused') {
    return ended(
      deps,
      'clone_failed',
      new SetupCloneError(`cloning the repository failed: ${cloned.gitError}`),
    );
  }
  if (cloned.kind === 'failed') {
    return couldNotStart(
      deps,
      `running the clone's container failed: ${cloned.dockerError}`,
    );
  }
  // For the image's own patch, against what was cloned, which the agent
  // cannot change: the input folder is read-only in its container.
  try {
    // Kept in host memory, outside every agent mount.
    const gitConfig = await readFile(join(workspace.code, '.git', 'config'));
    await writeBaseCommit(workspace, cloned.commit);
    return { kind: 'done', value: { baseCommit: cloned.commit, gitConfig } };
  } catch (error: unknown) {
    return couldNotStart(
      deps,
      `saving the cloned checkout's metadata failed: ${describe(error)}`,
      error,
    );
  }
}

/** The run proxy in its setup mode, up before the agent exists. */
async function startSetupProxy(
  deps: SetupDependencies,
  request: SetupRequest,
  workspace: RunWorkspace,
  networks: RunNetworks,
  started: Started,
  recordingProblems: string[],
): Promise<
  Step<Omit<Ready, 'workspace' | 'networks' | 'baseCommit' | 'gitConfig'>>
> {
  const phases: PhaseTimes = {
    agentStartedAt: undefined,
    stateReadsStartedAt: undefined,
  };
  const proxyName = `${containerName(request)}-proxy`;
  const proxy = deps.container.startProxy({
    name: proxyName,
    image: request.image,
    networks,
    gateway: request.gateway,
    // A setup has no product, key, rules or persona: nothing for the
    // recording to swap, match or mark.
    proxyInput: '{}',
    caDir: workspace.ca,
    setup: { allowedHosts: request.allowedHosts },
  });
  started.containers.push(proxyName);
  const recorded = Promise.all([
    pipeline(
      proxy.events,
      eventEnvelopeStream(deps.now, phases),
      createWriteStream(join(workspace.root, 'network.jsonl')),
    ),
    pipeline(proxy.errors, proxy.errorTail, discard()),
  ]).catch((error: unknown) => {
    recordingProblems.push(`the network record: ${describe(error)}`);
  });
  const listening = await waitForFirstLine(
    {
      container: deps.container,
      abandoned: deps.abandoned,
      stopping: deps.stopping,
      stopGraceSeconds: deps.stopGraceSeconds,
    },
    proxyName,
    proxy,
  );
  if (listening !== 'listening') {
    await recorded;
    const exit = await deps.container.readExit(proxyName);
    if (listening === 'stopped') return ended(deps, 'interrupted');
    return couldNotStart(
      deps,
      `starting the setup's network proxy failed: ${endedWords(proxy, exit)}`,
    );
  }
  const address = await deps.container.addressOn(proxyName, networks.run.name);
  if (address.kind === 'failed') {
    return couldNotStart(
      deps,
      `reading the network proxy's address failed: ${address.dockerError}`,
    );
  }
  if (endedEarly(deps)) return ended(deps, 'interrupted');
  return {
    kind: 'done',
    value: { proxy, proxyName, recorded, dns: address.address, phases },
  };
}

/**
 * The agent, until it exits, its time is up, the proxy under it ends, or the
 * attempt ends early; then the proxy and the networks go.
 */
async function runAgent(
  deps: SetupDependencies,
  request: SetupRequest,
  ready: Ready,
  started: Started,
): Promise<Step<Ran>> {
  const name = containerName(request);
  const { workspace } = ready;
  // The agent's time is its budget, and never past its token's death.
  ready.phases.agentStartedAt = deps.now();
  const budgetMs = Math.max(
    0,
    Math.min(
      request.timeBudgetSeconds * 1000,
      request.credentialExpiresAt.getTime() -
        ready.phases.agentStartedAt.getTime(),
    ),
  );
  if (endedEarly(deps)) return ended(deps, 'interrupted');
  if (budgetMs === 0) return ended(deps, 'agent_ended');
  const agent = deps.container.start({
    name,
    image: request.image,
    workspace,
    environment: request.environment,
    network: ready.networks.run.name,
    dns: ready.dns,
    setup: { noNewPrivileges: deps.noNewPrivileges },
  });
  started.containers.push(name);
  // A field, because it changes inside the callbacks below.
  const stop: { reason: StopReason | undefined } = { reason: undefined };
  let stopRequested = false;
  const halt = (reason: StopReason | undefined): void => {
    stop.reason ??= reason;
    if (stopRequested) return;
    stopRequested = true;
    if (!agent.producedOutput()) {
      // Docker may still be creating the container when the stop arrives.
      void Promise.race([
        agent.firstOutput.then(() => true),
        agent.finished.then(() => false),
      ]).then((produced) => {
        if (produced) return deps.container.stop(name, deps.stopGraceSeconds);
      });
    }
    // Never rejects: `stop` reports its own failures.
    void deps.container.stop(name, deps.stopGraceSeconds);
  };
  // A lost lease stops it with no reason of ours: nothing of it is kept.
  const onEndedEarly = (): void => {
    halt(deps.stopping.aborted ? 'shutdown' : undefined);
  };
  const early = AbortSignal.any([deps.abandoned, deps.stopping]);
  // Both, and in this order: a listener alone never hears a signal that
  // has already aborted.
  early.addEventListener('abort', onEndedEarly, { once: true });
  if (early.aborted) onEndedEarly();
  const budget = setTimeout(() => {
    halt('budget');
  }, budgetMs);
  const agentEnded = { value: false };
  void ready.proxy.finished.then(() => {
    if (!agentEnded.value) halt('proxy');
  });
  // What the agent printed, with its run token masked before it is written.
  const written = (into: string) =>
    createWriteStream(join(workspace.root, into));
  try {
    await Promise.all([
      pipeline(
        agent.events,
        markSecrets(request.secretValues),
        eventEnvelopeStream(deps.now),
        written('stream.jsonl'),
      ),
      pipeline(
        agent.errors,
        agent.errorTail,
        markSecrets(request.secretValues),
        written('stderr.log'),
      ),
      agent.finished,
    ]);
  } finally {
    clearTimeout(budget);
    early.removeEventListener('abort', onEndedEarly);
  }
  agentEnded.value = true;
  const exit = await deps.container.readExit(name);
  await deps.container.remove(name);
  started.containers.splice(started.containers.indexOf(name), 1);
  const proxyExit = await finishContainer(
    { container: deps.container, stopGraceSeconds: deps.stopGraceSeconds },
    ready.proxyName,
    { proxy: ready.proxy, recorded: ready.recorded },
    stop.reason === 'proxy' ? deps.now() : undefined,
  );
  started.containers.length = 0;
  await deps.container.removeNetworks(started.networks);
  started.networks.length = 0;
  return {
    kind: 'done',
    value: { exit, agent, proxyExit, stopped: stop.reason },
  };
}

/**
 * The ending, and what the attempt leaves stored: the transcript always, and
 * for an agent that finished, its commits and files, and its report.
 */
async function finish(
  deps: SetupDependencies,
  request: SetupRequest,
  ready: Ready,
  ran: Ran,
  started: Started,
  recordingProblems: readonly string[],
): Promise<SetupResult> {
  // Read through a function on every use: a signal changes while this runs.
  const abandoned = (): boolean => deps.abandoned.aborted;
  if (abandoned()) return { ending: undefined, failures: [], notes: [] };
  const notes: string[] = [];
  const failures: Error[] = [];
  const ending = await agentEnding(ready.workspace, ran, () =>
    endedWords(ready.proxy, ran.proxyExit),
  );
  if (ending.failure !== undefined) failures.push(ending.failure);
  const outcome =
    ending.ending === 'finished'
      ? {
          kind: 'finished' as const,
          left: await whatTheAgentLeft(deps, request, ready, started),
        }
      : { kind: 'ended' as const, ending: ending.ending };
  const left = outcome.kind === 'finished' ? outcome.left : undefined;
  if (left !== undefined) {
    notes.push(...left.notes);
    if (left.output.kind === 'failed') failures.push(left.output.failure);
  }
  const stored = await store(deps, request, ready.workspace, left);
  const problems = [...recordingProblems, ...stored.problems];
  if (problems.length > 0) {
    failures.push(
      new SetupRecordError(
        `storing what the setup left failed: ${problems.join('; ')}`,
      ),
    );
  }
  if (abandoned()) return { ending: undefined, failures, notes };
  if (outcome.kind === 'ended') {
    return { ending: { ending: outcome.ending }, failures, notes };
  }
  // Our collection failed, or what the publish reads could not all be
  // stored: the agent's work is there, and ours is what lost it.
  if (outcome.left.output.kind === 'failed' || !stored.outputWhole) {
    return { ending: { ending: 'interrupted' }, failures, notes };
  }
  return {
    ending: {
      ending: 'finished',
      baseCommit: ready.baseCommit,
      report: outcome.left.report,
    },
    failures,
    notes,
  };
}

/** A finished agent's commits and files, and its report's text. */
async function whatTheAgentLeft(
  deps: SetupDependencies,
  request: SetupRequest,
  ready: Ready,
  started: Started,
): Promise<{
  readonly output: Awaited<ReturnType<typeof collect>>;
  readonly report: string | null;
  readonly notes: readonly string[];
}> {
  const notes: string[] = [];
  const output = await collect(deps, request, ready, started);
  if (output.kind === 'unused') notes.push(output.why);
  const read = await readAgentReport(reportPath(ready.workspace));
  if (read.why !== undefined) notes.push(`report.json: ${read.why}`);
  return { output, report: read.text, notes };
}

/**
 * The transcript, and what the publish reads, masked with every value found
 * in any of them. `outputWhole` is whether every file the publish reads was
 * stored, `commits.json` last of all.
 */
async function store(
  deps: SetupDependencies,
  request: SetupRequest,
  workspace: RunWorkspace,
  left: Awaited<ReturnType<typeof whatTheAgentLeft>> | undefined,
): Promise<{
  readonly problems: readonly string[];
  readonly outputWhole: boolean;
}> {
  const transcript: SetupRecordFile[] = TRANSCRIPT.map(
    ({ file, mediaType }) => ({
      path: join(workspace.root, file),
      name: `transcript/${file}`,
      mediaType,
    }),
  );
  if (left !== undefined && left.report !== null) {
    transcript.push({
      path: reportPath(workspace),
      name: 'report.json',
      mediaType: 'application/json',
    });
  }
  const output =
    left?.output.kind === 'collected' ? publishable(left.output) : undefined;
  const values = new Set(request.secretValues);
  for (const file of [
    ...transcript,
    ...(output === undefined ? [] : [...output.files, output.last]),
  ]) {
    for (const value of await secretsIn(file.path)) values.add(value);
  }
  const common = {
    store: deps.store,
    prefix: request.recordPrefix,
    secretValues: [...values],
    stopWhen: () => deps.abandoned.aborted,
  };
  const transcriptStored = await storeSetupRecord({
    ...common,
    files: transcript,
  });
  const outputStored =
    output === undefined
      ? undefined
      : await storeSetupRecord({ ...common, ...output });
  return {
    problems: [...transcriptStored.problems, ...(outputStored?.problems ?? [])],
    outputWhole:
      outputStored === undefined || outputStored.problems.length === 0,
  };
}

/** The written files under `files/`, then `commits.json`, which names them. */
function publishable(collected: {
  readonly commitsPath: string;
  readonly files: ReadonlyMap<string, string>;
}): { readonly files: SetupRecordFile[]; readonly last: SetupRecordFile } {
  return {
    files: [...collected.files].map(([blob, path]) => ({
      path,
      name: `${SDK_SETUP_FILES_FOLDER}/${blob}`,
      mediaType: 'application/octet-stream',
    })),
    last: {
      path: collected.commitsPath,
      name: SDK_SETUP_COMMITS_FILE,
      mediaType: 'application/json',
    },
  };
}

/** Where the agent's `/output/report.json` is on this host. */
function reportPath(workspace: RunWorkspace): string {
  return join(workspace.output, basename(SDK_SETUP_AGENT_REPORT_PATH));
}

function containerName(request: SetupRequest): string {
  return `argus-run-setup-${request.attemptId}`;
}

/** How the agent's container ended, as the setup's ending. */
async function agentEnding(
  workspace: RunWorkspace,
  { stopped, exit, agent }: Ran,
  proxyEnded: () => string,
): Promise<{
  readonly ending:
    'finished' | 'could_not_start' | 'agent_ended' | 'interrupted';
  readonly failure?: Error;
}> {
  // The image says it never reached the agent: preparing it is ours.
  const notes = await readImageNotes(workspace);
  if (notes.neverStarted !== undefined) {
    return {
      ending: 'could_not_start',
      failure: new SetupStartError(
        `launching the agent failed: ${notes.neverStarted}`,
      ),
    };
  }
  if (exit.kind === 'never-started' || exit.kind === 'never-created') {
    return {
      ending: 'could_not_start',
      failure: new SetupStartError(
        `starting the agent's container failed: ${
          agent.recentErrors() || exit.dockerError
        }`,
      ),
    };
  }
  // What we did outranks what an exit code can say.
  if (stopped === 'proxy') {
    return {
      ending: 'interrupted',
      failure: new SetupInterruptedError(
        `keeping the setup's network proxy running failed: ${proxyEnded()}`,
      ),
    };
  }
  if (stopped === 'shutdown') return { ending: 'interrupted' };
  // The time limit, or the token's death: the agent did not finish.
  if (stopped === 'budget') return { ending: 'agent_ended' };
  if (exit.kind === 'exited') {
    return { ending: exit.exitCode === 0 ? 'finished' : 'agent_ended' };
  }
  return agent.producedOutput()
    ? {
        ending: 'interrupted',
        failure: new SetupInterruptedError(
          `reading how the agent's container ended failed: ${
            exit.kind === 'still-running'
              ? 'the container outlived the client reading it'
              : exit.dockerError
          }`,
        ),
      }
    : {
        ending: 'could_not_start',
        failure: new SetupStartError(
          `starting the agent's container failed: ${
            agent.recentErrors() ||
            (exit.kind === 'still-running'
              ? 'the container outlived the client reading it'
              : exit.dockerError)
          }`,
        ),
      };
}

/**
 * The agent's commits, by the collector in its own container, then read
 * back and checked here. `unused` is the agent's doing (history it rewrote,
 * more than the publish takes, output not in the contract's shape): nothing
 * is stored, and the publish ends `no_result`. `failed` is ours.
 */
async function collect(
  deps: SetupDependencies,
  request: SetupRequest,
  { workspace, baseCommit, gitConfig }: Ready,
  started: Started,
): Promise<
  | {
      readonly kind: 'collected';
      readonly commitsPath: string;
      readonly files: ReadonlyMap<string, string>;
    }
  | { readonly kind: 'unused'; readonly why: string }
  | { readonly kind: 'failed'; readonly failure: Error }
> {
  const folder = join(workspace.root, COLLECTED);
  // Its own extension, which tells Node whether to strip types.
  const script = join(
    workspace.root,
    `collect-commits${extname(COLLECTOR_FILE) === '.ts' ? '.mts' : '.mjs'}`,
  );
  const config = join(workspace.root, 'cloned-git-config');
  try {
    await writeFile(config, gitConfig, { flag: 'wx' });
    await chmod(config, 0o444);
    // Open to the agent's uid, which the collector runs as.
    await mkdir(folder, { mode: 0o777 });
    await chmod(folder, 0o777);
    await copyFile(COLLECTOR_FILE, script);
    await chmod(script, 0o444);
  } catch (error: unknown) {
    return {
      kind: 'failed',
      failure: new SetupInterruptedError(
        `preparing the commits' collection failed: ${describe(error)}`,
        { cause: error },
      ),
    };
  }
  const name = `${containerName(request)}-collect`;
  const stop = AbortSignal.any([
    deps.abandoned,
    deps.stopping,
    AbortSignal.timeout(COLLECT_TIMEOUT_MS),
  ]);
  const stopped = (): boolean => stop.aborted;
  if (stopped()) return collectionStopped(stop);
  started.containers.push(name);
  const ran = await deps.setupContainers.collect({
    name,
    stop,
    image: request.image,
    workspaceDir: workspace.code,
    collectDir: folder,
    script,
    config,
    argv: [
      SIMULATION_PROJECT_FOLDER,
      COLLECT_FOLDER,
      baseCommit,
      String(SDK_SETUP_COMMITS_MAX),
      String(SDK_SETUP_CHANGES_PER_COMMIT_MAX),
      String(SDK_SETUP_FILE_MAX_BYTES),
    ],
  });
  started.containers.pop();
  if (stopped()) return collectionStopped(stop);
  if (ran.kind === 'refused') {
    return {
      kind: 'unused',
      why: `the commits were not collected: ${ran.words}`,
    };
  }
  if (ran.kind === 'failed') {
    return {
      kind: 'failed',
      failure: new SetupInterruptedError(
        `collecting the agent's commits failed: ${ran.dockerError}`,
      ),
    };
  }
  const read = await readCollected(folder);
  if (read.kind === 'unusable') {
    return { kind: 'unused', why: `the commits were not used: ${read.why}` };
  }
  return {
    kind: 'collected',
    commitsPath: join(folder, SDK_SETUP_COMMITS_FILE),
    files: read.files,
  };
}

function collectionStopped(stop: AbortSignal): {
  kind: 'failed';
  failure: Error;
} {
  return {
    kind: 'failed',
    failure: new SetupInterruptedError(
      `collecting the agent's commits stopped: ${describe(stop.reason)}`,
      { cause: stop.reason },
    ),
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
