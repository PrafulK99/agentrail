import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

import type {
  RecordParts,
  SimulationAssignment,
  SimulationGatewayAddress,
  SimulationPreparedCode,
  SimulationProxyInput,
  SimulationStage,
} from '@agentrail/contracts';
import { markSecrets } from '@agentrail/simulation-tokens';

import type {
  ContainerExit,
  ContainerRuntime,
  RunNetworks,
  StartedContainer,
} from '../container/agent-container.js';
import {
  eventEnvelopeStream,
  type PhaseTimes,
} from '../record/event-stream.js';
import { markFoundSecrets } from '../record/found-secrets.js';
import type { LiveLog } from '../record/live-log.js';
import type { ImageNotes } from '../record/image-notes.js';
import type { StoredArtifact, StoredRecord } from '../record/record-writer.js';
import type { WorkspaceArchive } from '../record/workspace-archive.js';
import {
  decideParts,
  everyPart,
  PART_OF_RECORD_LOST,
  partsThatApply,
  RECORD_NOT_STORED,
  type PartsThatApply,
} from './record-parts.js';
import {
  ABANDONED,
  BROWSER_DID_NOT_START,
  BrowserStartError,
  COULD_NOT_START,
  decideOutcome,
  INTERRUPTED,
  OVERLAY_REFUSED,
  OverlayRefusedError,
  RunInterruptedError,
  RunRecordError,
  RunStartError,
  setupFailure,
  STOPPED,
  type ContainerConclusion,
  type RunOutcome,
} from './run-outcome.js';
import {
  createRunWorkspace,
  writeBaseCommit,
  writeBrowserAddress,
  writeBrowserEndpoint,
  writeBrowserImageDigest,
  browserRecordingFailed,
  PROXY_RULES_PATH,
  SEEN_SECRETS_PATH,
  seenSecretsFile,
  writeProxyRules,
  type RunWorkspace,
} from './run-workspace.js';

/**
 * The sequence, and nothing else. No Docker flag, no git command and no
 * storage key appears in this file: each of those lives in the one capability
 * that owns it, and this is the only place that knows the order they happen in
 * and how a run ended (runtime LLD 4.1).
 *
 * It returns an outcome and never throws. Every internal failure is caught
 * where it happens and becomes an ending or a recording problem, because a
 * single per-run fault that escaped would reject the claim loop's promise and
 * stop every concurrent run with it.
 */
export interface RunRequest {
  readonly runId: string;
  /**
   * The attempt. Everything on this host is named for it rather than for the
   * run: a second attempt at the same run can land on the same host, and a
   * directory or a container named for the run alone would collide with the
   * first -- a copy into a non-empty directory mixes two attempts' code, and
   * Docker refuses a duplicate name.
   */
  readonly executionId: string;
  readonly promptText: string;
  /** Resolved before it reached here. The runner never picks an image. */
  readonly image: string;
  /** Passed to the agent and never validated against anything. */
  readonly model: string;
  /**
   * Set inside the container verbatim. Whichever component resolved the image
   * also resolved the variable names its agent expects; this one holds no
   * agent vocabulary and cannot develop any, because it is never handed any.
   */
  readonly environment: Readonly<Record<string, string>>;
  /**
   * Where the credential gateway named in `environment` is. The run's proxy
   * passes connections to it through untouched.
   */
  readonly gateway: SimulationGatewayAddress;
  /**
   * The prepared repository image the run starts from, and the commit it
   * holds. Absent for a run that starts from an empty project.
   */
  readonly repository: SimulationPreparedCode | undefined;
  readonly timeBudgetSeconds: number;
  /**
   * `records/<run>/<execution>/`. Where this run's record goes, decided by
   * whoever launched it: the runner writes under the prefix it is handed and
   * never invents one.
   */
  readonly recordPrefix: string;
  /**
   * `live/<run>/<execution>/`. Where the agent's log so far is kept while it
   * works, decided the same way.
   */
  readonly livePrefix: string;
  /** The workflow version's overlay tar, in the record bucket. */
  readonly overlayKey: string | undefined;
  /** Written as `/input/mcp.json` when the MCP server is preinstalled. */
  readonly mcpConfig: SimulationAssignment['mcpConfig'];
  /** When set, the run gets a browser container before the agent. */
  readonly browserSetup: SimulationAssignment['browserSetup'];
  /**
   * The proxy container's input. Never read here: it goes to the proxy and to
   * `argus-setup` as one JSON value through the process environment. What is
   * read is only whether there is anything for `argus-setup` to do.
   */
  readonly proxy: SimulationProxyInput;
  /** Every exact value the stored record must not hold. */
  readonly secretValues: readonly string[];
}

/**
 * Every exact value the stored record must not hold: the API's list, and the
 * Self-Test token the proxy sends the product, which a product that echoes
 * its request headers would otherwise put in the record.
 */
export function recordSecretValuesOf(
  request: Pick<RunRequest, 'secretValues' | 'proxy'>,
): readonly string[] {
  const selfTest = request.proxy.selfTestToken;
  return selfTest === undefined
    ? request.secretValues
    : [...request.secretValues, selfTest];
}

export interface RunRecordDestinations {
  readonly events: Writable;
  readonly errors: Writable;
  /** The network proxy's lines, wrapped as the agent's events are. */
  readonly network: Writable;
  /** Opened only when `argus-setup prepare` runs: `setup.jsonl`. */
  readonly setup: () => Writable;
  /** Opened only when `argus-setup state-read` runs: `state-read.json`. */
  readonly stateRead: () => Writable;
}

export interface RunDependencies {
  readonly runRoot: string;
  readonly container: ContainerRuntime;
  readonly openRecord: (
    workspace: RunWorkspace,
  ) => Promise<RunRecordDestinations>;
  readonly readImageNotes: (workspace: RunWorkspace) => Promise<ImageNotes>;
  readonly archiveWorkspace: (
    workspace: RunWorkspace,
  ) => Promise<WorkspaceArchive>;
  readonly storeRecord: (request: {
    readonly prefix: string;
    readonly workspace: RunWorkspace;
    readonly archivePath: string | undefined;
    /** False when setup failed before the agent started. */
    readonly agentRan: boolean;
    /** Stop between objects once this is true. See `abandoned` below. */
    readonly stopWhen: () => boolean;
    readonly secretValues: readonly string[];
    readonly placeholder: string | undefined;
  }) => Promise<StoredRecord>;
  /** Copies the overlay tar at `key` in the record bucket to `into`. */
  readonly readOverlay: (key: string, into: string) => Promise<void>;
  /**
   * The browser image this runner was deployed with, `<repository>@<digest>`
   * (the deploy settings, as the runner's own image is). A run with a browser
   * setup starts it and records it.
   */
  readonly browserImage: string | undefined;
  readonly stopGraceSeconds: number;
  readonly now: () => Date;
  readonly onStage: (stage: SimulationStage, at: Date) => void;
  /** Keeps the agent's log so far readable while it works. */
  readonly openLiveLog: (prefix: string) => LiveLog;
  /**
   * Aborted when this attempt is no longer ours -- the lease went to someone
   * else while the agent was working. The container is stopped and nothing is
   * collected or stored, because a record nothing points at is storage nobody
   * will ever read and nobody can delete by run.
   */
  readonly abandoned?: AbortSignal;
  /**
   * Aborted when this host is stopping and its shutdown budget has run out.
   * The attempt is still ours, so it ends like any other: the container is
   * stopped with its grace period, which is what lets its entrypoint copy the
   * session out, and what it recorded is collected and stored.
   */
  readonly stopping?: AbortSignal;
}

export interface RunResult {
  readonly runId: string;
  readonly containerName: string;
  /** Absent only when the run died before its directory existed. */
  readonly workspace: RunWorkspace | undefined;
  readonly outcome: RunOutcome;
  /** What the container's own process reported, kept for diagnosis only. */
  readonly observedExitCode: number | undefined;
  /**
   * The commit the run's prepared image holds, once its code is in place.
   * Absent when the attempt never got that far, which is an honest unknown
   * rather than a guess.
   */
  readonly repositoryCommit: string | undefined;
  /** One per stored file. Empty when the run died before it produced any. */
  readonly artifacts: readonly StoredArtifact[];
  /**
   * The files the live log wrote, to remove once the ending is accepted.
   * Empty when the agent never started.
   */
  readonly liveFiles: readonly string[];
  /**
   * What the image said about launching and ending the agent. Operational, for
   * whoever is debugging the runner, and deliberately not part of the record:
   * the record is what the agent produced, and this is what we did.
   */
  readonly imageNotes: readonly string[];
  /**
   * What the agent said about itself, as the image wrote it. Absent when the
   * image wrote none, or when the run never got that far -- the record states
   * an honest unknown rather than repeating what was requested.
   */
  readonly agentReportedVersion: string | undefined;
  /**
   * Whether each part of the record says everything that happened. A
   * recording or storage problem lands here and never in the ending, because
   * it is never an agent failure and must never end a run the agent could
   * have finished.
   */
  readonly parts: RecordParts;
  /**
   * What went wrong on our side, in the words of whatever refused: the reason
   * behind an ending of ours, and what the record lost. Logged and reported
   * by whoever runs the attempt, and never sent to the control plane, because
   * the ending and the note are what customers read.
   */
  readonly failures: readonly Error[];
}

/**
 * What an attempt started on this host and must not leave behind if it
 * throws: the proxy, a privileged container that would otherwise serve until
 * the next restart's sweep; the browser; the agent's container, which keeps
 * the run network in use; and the run's two networks.
 */
interface Started {
  readonly containers: string[];
  readonly networks: string[];
}

export async function executeRun(
  deps: RunDependencies,
  request: RunRequest,
): Promise<RunResult> {
  const started: Started = { containers: [], networks: [] };
  const applies = partsThatApply(request);
  try {
    return await runSequence(deps, request, applies, started);
  } catch (error: unknown) {
    // Nothing escapes. Every seam below is injected and any of them may throw
    // rather than reject -- a host out of file descriptors makes `spawn`
    // return a child with no streams, and touching them throws synchronously.
    // Letting that out would stop the process and take every concurrent run
    // with it, which is the fault this file exists to prevent. The agent
    // may have started, so the honest ending is that something outside it
    // ended the run.
    const cleanUp = await removeStarted(deps, started);
    return {
      runId: request.runId,
      containerName: `argus-run-${request.executionId}`,
      workspace: undefined,
      outcome: { ending: 'interrupted', cause: INTERRUPTED },
      observedExitCode: undefined,
      repositoryCommit: undefined,
      artifacts: [],
      // Whatever it wrote stays for the live folder's expiry rule: the
      // attempt threw, so what it holds is not known here.
      liveFiles: [],
      imageNotes: [],
      agentReportedVersion: undefined,
      parts: everyPart(applies, {
        state: 'incomplete',
        note: RECORD_NOT_STORED,
      }),
      failures: [
        new RunInterruptedError(
          `running the attempt failed, before its record was written: ${[
            describe(error),
            ...cleanUp,
          ].join('; ')}`,
          { cause: error },
        ),
      ],
    };
  }
}

/**
 * Stops and removes each container an attempt that threw had started, then
 * its networks. What could not be done is returned, to be named beside the
 * cause: the throw that got us here may be the same exhaustion that makes
 * these fail too.
 */
async function removeStarted(
  deps: RunDependencies,
  started: Started,
): Promise<string[]> {
  const problems: string[] = [];
  // Last started first: the agent and the browser before the proxy.
  for (const name of [...started.containers].reverse()) {
    try {
      await deps.container.stop(name, deps.stopGraceSeconds);
      await deps.container.remove(name);
    } catch (error: unknown) {
      problems.push(`the container ${name} was left: ${describe(error)}`);
    }
  }
  try {
    await deps.container.removeNetworks(started.networks);
  } catch (error: unknown) {
    problems.push(
      `the networks ${started.networks.join(', ')} were left: ${describe(error)}`,
    );
  }
  started.containers.length = 0;
  started.networks.length = 0;
  return problems;
}

async function runSequence(
  deps: RunDependencies,
  request: RunRequest,
  applies: PartsThatApply,
  started: Started,
): Promise<RunResult> {
  const containerName = `argus-run-${request.executionId}`;
  // Read through a function on every use. A property read would be narrowed
  // by the type checker after the first check and then assumed unchanged --
  // which is exactly wrong for a signal, whose whole purpose is to change
  // while this sequence is running.
  const abandoned = (): boolean => deps.abandoned?.aborted === true;
  const stopping = (): boolean => deps.stopping?.aborted === true;
  const fail = (outcome: RunOutcome, failure?: Error): RunResult => ({
    runId: request.runId,
    containerName,
    workspace: undefined,
    outcome,
    observedExitCode: undefined,
    repositoryCommit: undefined,
    artifacts: [],
    liveFiles: [],
    imageNotes: [],
    agentReportedVersion: undefined,
    // A run that never started recorded everything there was to record.
    parts: everyPart(applies, { state: 'complete' }),
    failures: failure === undefined ? [] : [failure],
  });
  const couldNotStart = (failure: Error): RunResult =>
    fail({ ending: 'could_not_start', cause: COULD_NOT_START }, failure);
  const browserDidNotStart = (failure: BrowserStartError): RunResult =>
    fail({ ending: 'could_not_start', cause: BROWSER_DID_NOT_START }, failure);

  deps.onStage('preparing', deps.now());

  let workspace: RunWorkspace;
  try {
    workspace = await createRunWorkspace(deps.runRoot, request.executionId, {
      promptText: request.promptText,
      model: request.model,
      mcpConfig: request.mcpConfig,
    });
  } catch (error: unknown) {
    return couldNotStart(
      new RunStartError(
        `preparing the run's folders failed: ${describe(error)}`,
        { cause: error },
      ),
    );
  }

  // A run that names no repository starts in an empty project, which is not a
  // lesser case: it is what a customer asking an agent to start something new
  // actually has.
  let repositoryCommit: string | undefined;
  if (request.repository) {
    // The code and the agent's home come out of the repository's prepared
    // image: the repository at one commit, with its setup command already
    // run. Preparing the starting code is ours to get right, so an image that
    // will not pull or a copy that fails is never an agent failure.
    const { preparedImage, commit } = request.repository;
    const prepared = await deps.container.ensureImage(preparedImage);
    if (prepared.kind === 'unavailable') {
      return {
        ...couldNotStart(
          new RunStartError(
            `pulling the repository image failed: ${prepared.dockerError}`,
            { image: preparedImage },
          ),
        ),
        workspace,
      };
    }
    const copied = await deps.container.copyPreparedCode({
      preparedImage,
      workspaceDir: workspace.code,
      homeDir: workspace.home,
    });
    if (copied.kind === 'failed') {
      return {
        ...couldNotStart(
          new RunStartError(
            `copying the code out of the repository image failed: ${copied.dockerError}`,
            { image: preparedImage },
          ),
        ),
        workspace,
      };
    }
    repositoryCommit = commit;
    try {
      await writeBaseCommit(workspace, commit);
    } catch (error: unknown) {
      return {
        ...couldNotStart(
          new RunStartError(
            `writing the base commit failed: ${describe(error)}`,
            { cause: error },
          ),
        ),
        workspace,
      };
    }
  }

  // Before the clock starts, so a cold host's pull is not charged to the
  // agent's budget and its progress output is not mixed into the run's stderr.
  const image = await deps.container.ensureImage(request.image);
  if (image.kind === 'unavailable') {
    return {
      ...couldNotStart(
        new RunStartError(
          `pulling the run image failed: ${image.dockerError}`,
          {
            image: request.image,
          },
        ),
      ),
      workspace,
    };
  }

  // The workflow's overlay, committed over the code as one commit, so the
  // agent's diff is against the code with the overlay in it (runtime LLD
  // 4.1). In a container of the run image, which is why it waits for it.
  if (request.overlayKey !== undefined) {
    const overlay = join(workspace.root, 'overlay.tar');
    try {
      await deps.readOverlay(request.overlayKey, overlay);
    } catch (error: unknown) {
      return {
        ...couldNotStart(
          new RunStartError(
            `reading the overlay ${request.overlayKey} failed: ${describe(error)}`,
            { cause: error },
          ),
        ),
        workspace,
      };
    }
    const committed = await deps.container.commitOverlay({
      image: request.image,
      workspace,
      overlay,
    });
    if (committed.kind === 'refused') {
      return {
        ...fail(
          { ending: 'could_not_start', cause: OVERLAY_REFUSED },
          new OverlayRefusedError(
            `the overlay was refused, nothing of it unpacked: ${committed.members}`,
          ),
        ),
        workspace,
      };
    }
    if (committed.kind === 'failed') {
      return {
        ...couldNotStart(
          new RunStartError(
            `committing the overlay failed: ${committed.dockerError}`,
            { image: request.image },
          ),
        ),
        workspace,
      };
    }
    try {
      await writeBaseCommit(workspace, committed.commit);
    } catch (error: unknown) {
      return {
        ...couldNotStart(
          new RunStartError(
            `writing the overlay's commit failed: ${describe(error)}`,
            { cause: error },
          ),
        ),
        workspace,
      };
    }
  }

  // The browser's image is pulled now too, for the same reason.
  const browserImage = applies.browser ? deps.browserImage : undefined;
  if (applies.browser) {
    if (browserImage === undefined) {
      return {
        ...browserDidNotStart(
          new BrowserStartError(
            'the run has a browser setup, and this runner was deployed with no browser image',
          ),
        ),
        workspace,
      };
    }
    const pulled = await deps.container.ensureImage(browserImage);
    if (pulled.kind === 'unavailable') {
      return {
        ...browserDidNotStart(
          new BrowserStartError(
            `pulling the browser image ${browserImage} failed: ${pulled.dockerError}`,
          ),
        ),
        workspace,
      };
    }
  }

  let record: RunRecordDestinations;
  try {
    record = await deps.openRecord(workspace);
  } catch (error: unknown) {
    return {
      ...couldNotStart(
        new RunStartError(
          `opening the run's record failed: ${describe(error)}`,
          {
            cause: error,
          },
        ),
      ),
      workspace,
    };
  }

  // Checked before anything is started, because the abort can arrive at any
  // moment before this -- during a cold `docker pull`, during the copy of a
  // large repository, while the shutdown budget expires. Starting here would
  // run an agent nobody is waiting for: on a run another host already owns,
  // or on a host that is going away.
  if (abandoned()) return { ...fail(ABANDONED), workspace };
  if (stopping()) return { ...fail(STOPPED), workspace };

  const recordingProblems: string[] = [];
  const keep = async (what: string, work: Promise<unknown>): Promise<void> => {
    try {
      await work;
    } catch (error: unknown) {
      recordingProblems.push(`${what}: ${describe(error)}`);
    }
  };

  // Everything below runs on the run's own networks. A failure from here on
  // stops what was started and removes the networks before it returns.
  const tearDown = async (): Promise<void> => {
    // The browser before the proxy it reaches the internet through.
    for (const name of [...started.containers].reverse()) {
      await deps.container.stop(name, deps.stopGraceSeconds);
      await deps.container.remove(name);
    }
    started.containers.length = 0;
    await deps.container.removeNetworks(started.networks);
    started.networks.length = 0;
  };
  // What was written to the run directory before the run could not start:
  // nothing of it is stored, so those parts are short, not complete.
  const unstored = { network: false, setup: false, browser: false };
  const failStarted = async (result: RunResult): Promise<RunResult> => {
    await tearDown();
    const lost = { state: 'incomplete', note: PART_OF_RECORD_LOST } as const;
    return {
      ...result,
      workspace,
      parts: {
        ...result.parts,
        ...(unstored.network ? { network: lost } : {}),
        ...(unstored.setup && applies.setup ? { setup: lost } : {}),
        ...(unstored.browser && applies.browser ? { browser: lost } : {}),
      },
    };
  };

  const created = await deps.container.createRunNetworks({
    run: `${containerName}-network`,
    outside: `${containerName}-outside`,
  });
  if (created.kind === 'failed') {
    return {
      ...couldNotStart(
        new RunStartError(
          `creating the run's networks failed: ${created.dockerError}`,
        ),
      ),
      workspace,
    };
  }
  const { networks } = created;
  started.networks.push(networks.run.name, networks.outside.name);

  // The two times every network line is stamped against (runtime LLD 5.3),
  // set as the sequence reaches each.
  const phases: PhaseTimes = {
    agentStartedAt: undefined,
    stateReadsStartedAt: undefined,
  };
  const proxyName = `${containerName}-proxy`;
  // The proxy's input is the assignment's `proxy` value, its rules moved to
  // a file the proxy reads at `rulesFile`: the runner never reads either.
  // The credentials it sees sent go to `seenSecretsFile`, which the runner
  // reads to mask them in the record.
  const { rules, ...proxyRest } = request.proxy;
  const rulesFile = await writeProxyRules(workspace, rules);
  const proxyInput = JSON.stringify({
    ...proxyRest,
    rulesFile: PROXY_RULES_PATH,
    seenSecretsFile: SEEN_SECRETS_PATH,
  });
  const network = await startNetworkProxy(deps, request, {
    name: proxyName,
    networks,
    proxyInput,
    caDir: workspace.ca,
    rulesFile,
    seenSecretsFile: seenSecretsFile(workspace),
    record: record.network,
    phases,
    keep,
  });
  if (network.kind === 'not-started') {
    return failStarted(fail(network.outcome, network.failure));
  }
  const { proxy } = network;
  started.containers.push(proxyName);
  unstored.network = true;

  const proxyAddress = await deps.container.addressOn(
    proxyName,
    networks.run.name,
  );
  if (proxyAddress.kind === 'failed') {
    return failStarted(
      couldNotStart(
        new RunStartError(
          `reading the network proxy's address failed: ${proxyAddress.dockerError}`,
        ),
      ),
    );
  }
  const dns = proxyAddress.address;

  // The browser, when the workflow names a browser setup: on the run network
  // as the agent will be, up before anything signs in through it.
  const browserName = `${containerName}-browser`;
  let browser: RunBrowser | undefined;
  // Reached directly by `argus-setup`, never through mitmproxy: the gateway,
  // and the browser once it has an address.
  const direct = [request.gateway.host];
  let browserEndpoint: string | undefined;
  let browserAddress: string | undefined;
  if (browserImage !== undefined) {
    const startedBrowser = await startBrowser(deps, {
      name: browserName,
      image: browserImage,
      network: networks.run.name,
      dns,
      workspace,
      keep,
    });
    if (startedBrowser.kind === 'not-started') {
      return failStarted(fail(startedBrowser.outcome, startedBrowser.failure));
    }
    browser = startedBrowser;
    unstored.browser = true;
    started.containers.push(browserName);
    const address = await deps.container.addressOn(
      browserName,
      networks.run.name,
    );
    if (address.kind === 'failed') {
      return failStarted(
        browserDidNotStart(
          new BrowserStartError(
            `reading the browser's address failed: ${address.dockerError}`,
          ),
        ),
      );
    }
    direct.push(address.address);
    browserAddress = address.address;
    try {
      browserEndpoint = await writeBrowserEndpoint(workspace, address.address);
    } catch (error: unknown) {
      return failStarted(
        couldNotStart(
          new RunStartError(
            `writing the browser's endpoint failed: ${describe(error)}`,
            { cause: error },
          ),
        ),
      );
    }
  }

  // `argus-setup` in the proxy, ended by the attempt ending early: a product
  // whose answer never ends would otherwise hold it, the proxy, the networks
  // and this slot through a stop. Stopping the proxy ends the exec.
  const execInProxyUntilStopped = async (
    request: Parameters<RunDependencies['container']['execInProxy']>[0],
  ): ReturnType<RunDependencies['container']['execInProxy']> => {
    const endedEarly = AbortSignal.any(
      [deps.abandoned, deps.stopping].filter((signal) => signal !== undefined),
    );
    const stopProxy = (): void => {
      void deps.container.stop(proxyName, deps.stopGraceSeconds);
    };
    if (endedEarly.aborted) stopProxy();
    endedEarly.addEventListener('abort', stopProxy, { once: true });
    try {
      return await deps.container.execInProxy(request);
    } finally {
      endedEarly.removeEventListener('abort', stopProxy);
    }
  };

  // A refused seed or a failed sign-in is the product's answer, and what
  // setup wrote, with the network and the browser beside it, is the evidence
  // of it: stored, though the agent never ran. The proxy and the browser are
  // stopped as after an agent, so each has written its record whole.
  const failStoringSetup = async (result: RunResult): Promise<RunResult> => {
    const browserExit =
      browser === undefined
        ? undefined
        : await finishContainer(deps, browserName, browser, undefined);
    const proxyExit = await finishContainer(
      deps,
      proxyName,
      network,
      undefined,
    );
    started.containers.length = 0;
    await deps.container.removeNetworks(started.networks);
    started.networks.length = 0;
    // The lease moved on while the containers stopped: nothing is stored.
    if (abandoned()) return failStarted(fail(ABANDONED));
    if (browserImage !== undefined) {
      await keep(
        'writing the browser image digest',
        writeBrowserImageDigest(workspace, browserImage),
      );
    }
    if (browserAddress !== undefined) {
      await keep(
        "writing the browser's address",
        writeBrowserAddress(workspace, browserAddress),
      );
    }
    const stored = await deps.storeRecord({
      prefix: request.recordPrefix,
      workspace,
      archivePath: undefined,
      agentRan: false,
      stopWhen: abandoned,
      secretValues: recordSecretValuesOf(request),
      placeholder: request.proxy.keySwap?.placeholder,
    });
    // As after an agent: a refused write loses every part; how the proxy
    // and the browser ended loses only that container's own part.
    const shared = [...recordingProblems, ...stored.problems];
    const networkProblems = describeEnding(
      'network recording',
      undefined,
      proxyExit,
      proxy,
    );
    const browserProblems =
      browser === undefined || browserExit === undefined
        ? []
        : describeEnding('browser', undefined, browserExit, browser.container);
    const problems = [...shared, ...networkProblems, ...browserProblems];
    if (problems.length === 0) {
      return { ...result, workspace, artifacts: stored.artifacts };
    }
    const lost = { state: 'incomplete', note: PART_OF_RECORD_LOST } as const;
    const everyPart = shared.length > 0;
    return {
      ...result,
      workspace,
      artifacts: stored.artifacts,
      parts: {
        ...result.parts,
        ...(everyPart || networkProblems.length > 0 ? { network: lost } : {}),
        ...(everyPart ? { setup: lost } : {}),
        ...(applies.browser && (everyPart || browserProblems.length > 0)
          ? { browser: lost }
          : {}),
      },
      failures: [
        ...result.failures,
        new RunRecordError(
          `collecting the run's record failed: ${problems.join('; ')}`,
        ),
      ],
    };
  };

  // The seeds and the sign-in, before the agent exists (runtime LLD 5.4).
  // The agent starts only once this has exited 0.
  if (applies.setup) {
    unstored.setup = true;
    const prepared = await execInProxyUntilStopped({
      name: proxyName,
      // The sign-in needs the browser; the endpoint is not secret.
      argv: [
        'argus-setup',
        'prepare',
        ...(browserEndpoint === undefined ? [] : [browserEndpoint]),
      ],
      proxyInput,
      direct,
      output: record.setup(),
    });
    // A setup ended by a stop is the stop's, not a failed seed.
    if (abandoned()) return failStarted(fail(ABANDONED));
    if (stopping()) return failStarted(fail(STOPPED));
    const failed = setupFailure(prepared);
    if (failed !== undefined) {
      return failStoringSetup(fail(failed.outcome, failed.failure));
    }
  }

  // Asked again: the browser and the setup can take a while.
  if (abandoned()) return failStarted(fail(ABANDONED));
  if (stopping()) return failStarted(fail(STOPPED));

  // Set before the agent's container exists, so none of its requests can
  // begin before it. The budget starts here too (runtime LLD 4.1).
  phases.agentStartedAt = deps.now();
  deps.onStage('running', phases.agentStartedAt);
  const container = deps.container.start({
    name: containerName,
    image: request.image,
    workspace,
    environment: request.environment,
    network: networks.run.name,
    dns,
  });
  // On the run network until it is removed: a throw before then must stop it
  // first, or neither network can be removed.
  started.containers.push(containerName);

  // Set before the stop is sent, so that however the container ends up dying,
  // the fact that we are what killed it -- and why -- is already true when it
  // is read. An exit code cannot tell us either.
  //
  // It holds ONE fact: why WE stopped it. Abandonment used to be recorded
  // here too, and a single variable answering two questions with opposite
  // tie-breaks is what made a budget stop mask a later lost lease -- the
  // budget wrote `reason` first, the abandonment's `??=` did nothing, and the
  // run uploaded a record nobody would ever point at. Abandonment is read from
  // the signal, at each decision, below. The budget and this host stopping
  // are one question, what stopped the container, so the first one wins.
  const stop: {
    reason: 'budget' | 'shutdown' | 'proxy' | 'browser' | undefined;
  } = {
    reason: undefined,
  };
  // The same stop, with the same grace period, whichever way the attempt ends
  // early, so the entrypoint copies the session out. A host that is stopping
  // is remembered here, because that attempt is still ours and its record is
  // collected; a lease that moved on is read from its own signal, below.
  const abandon = (): void => {
    if (stopping()) stop.reason ??= 'shutdown';
    void deps.container.stop(containerName, deps.stopGraceSeconds);
  };
  const endedEarly = AbortSignal.any(
    [deps.abandoned, deps.stopping].filter((signal) => signal !== undefined),
  );
  // Both, and in this order. `addEventListener` on a signal that has ALREADY
  // aborted never fires -- the event is gone -- so a listener alone silently
  // misses every abort that arrived before this line, and the container would
  // run to its full budget with nothing stopping it.
  endedEarly.addEventListener('abort', abandon, { once: true });
  if (endedEarly.aborted) abandon();
  const budget = setTimeout(() => {
    stop.reason ??= 'budget';
    // Not awaited, and safe not to be: `stop` reports its own failures and
    // never rejects. A rejection here would have no handler, and an unhandled
    // rejection ends the process -- every concurrent run with it.
    void deps.container.stop(containerName, deps.stopGraceSeconds);
  }, request.timeBudgetSeconds * 1000);

  // A proxy that ends while the agent works leaves the agent with a network
  // whose connections go nowhere, and a record that stopped mid-way; a
  // browser that ends leaves it driving nothing. Either way the agent is
  // stopped, as for the budget, and the attempt ends as ours to retry: a run
  // whose network or browser broke under it is never recorded as the agent's
  // failure.
  // Fields rather than variables, for the reason `stop` is one: they change
  // inside a callback, and a narrowed variable would be assumed unchanged.
  const agentEnded = { value: false };
  const proxyEnd: { at: Date | undefined } = { at: undefined };
  const browserEnd: { at: Date | undefined } = { at: undefined };
  void proxy.finished.then(() => {
    if (agentEnded.value) return;
    proxyEnd.at = deps.now();
    stop.reason ??= 'proxy';
    void deps.container.stop(containerName, deps.stopGraceSeconds);
  });
  void browser?.container.finished.then(() => {
    if (agentEnded.value) return;
    browserEnd.at = deps.now();
    stop.reason ??= 'browser';
    void deps.container.stop(containerName, deps.stopGraceSeconds);
  });

  const live = deps.openLiveLog(request.livePrefix);
  // What the live stage masked, which the stored stream no longer holds:
  // handed to the record writer with the run's own secrets.
  const liveFound = new Set<string>();
  try {
    await Promise.all([
      keep(
        'event stream',
        pipeline(
          container.events,
          // Before the live log, which is stored as it goes: a value the API
          // named as secret never reaches storage, the live folder included.
          // Before the envelope too, which hands the live log whole lines.
          markSecrets(recordSecretValuesOf(request)),
          eventEnvelopeStream(deps.now),
          // On those whole lines: what the run picked up -- a secret by its
          // shape, or a credential the proxy has seen it send.
          markFoundSecrets(
            seenSecretsFile(workspace),
            request.proxy.keySwap?.placeholder,
            liveFound,
          ),
          live.tap,
          record.events,
        ),
      ),
      keep(
        'error output',
        pipeline(container.errors, container.errorTail, record.errors),
      ),
      // Never a recording problem: it resolves however the container ended,
      // and what went wrong is read from the container instead.
      container.finished,
    ]);
  } finally {
    clearTimeout(budget);
    endedEarly.removeEventListener('abort', abandon);
  }

  agentEnded.value = true;

  deps.onStage('finishing', deps.now());
  // The last lines the agent printed, readable until the record replaces
  // them. Never a recording problem: the record is the run's folder.
  await live.finish();
  const exit = await deps.container.readExit(containerName);
  await deps.container.remove(containerName);
  started.containers.splice(started.containers.indexOf(containerName), 1);

  // The product's state after the agent, whatever ended it: a run stopped at
  // its budget is read as one that finished. The agent's container is gone,
  // so nothing that begins from here on is the agent's.
  // Its own part's: a read that failed leaves the rest of the record whole.
  const stateReadProblems: string[] = [];
  if (applies.state_read && !abandoned()) {
    phases.stateReadsStartedAt = deps.now();
    const read = await execInProxyUntilStopped({
      name: proxyName,
      argv: ['argus-setup', 'state-read'],
      proxyInput,
      direct,
      output: record.stateRead(),
    });
    if (read.kind === 'failed' || read.exitCode !== 0) {
      stateReadProblems.push(
        `reading the product's state failed: ${
          read.kind === 'failed'
            ? read.dockerError
            : `argus-setup state-read exited ${String(read.exitCode)}: ${read.stderr}`
        }`,
      );
    }
  }

  const browserExit =
    browser === undefined
      ? undefined
      : await finishContainer(deps, browserName, browser, browserEnd.at);
  const proxyExit = await finishContainer(
    deps,
    proxyName,
    network,
    proxyEnd.at,
  );
  started.containers.length = 0;
  await deps.container.removeNetworks(started.networks);
  started.networks.length = 0;
  const networkProblems = describeEnding(
    'network recording',
    proxyEnd.at,
    proxyExit,
    proxy,
  );
  const browserProblems =
    browser === undefined || browserExit === undefined
      ? []
      : describeEnding(
          'browser',
          browserEnd.at,
          browserExit,
          browser.container,
        );

  // The digest of the browser this run used, written by this process once
  // the browser has stopped, so nothing in the run could have changed it.
  let recordingFailed = false;
  if (browserAddress !== undefined) {
    await keep(
      "writing the browser's address",
      writeBrowserAddress(workspace, browserAddress),
    );
  }
  if (browserImage !== undefined) {
    await keep(
      'writing the browser image digest',
      writeBrowserImageDigest(workspace, browserImage),
    );
    await keep(
      "reading the browser's recording errors",
      browserRecordingFailed(workspace).then((failed) => {
        recordingFailed = failed;
      }),
    );
  }

  // Nothing is collected or stored for an attempt that is no longer ours. The
  // objects would sit under a prefix no row points at, unreadable through the
  // API and undeletable with the run they belonged to.
  //
  // Asked of the signal rather than of `stop.reason`, and asked again inside
  // the collection: the abort can arrive after the listener was removed, while
  // the exit is being read, or during an archive and upload that on a real
  // repository take minutes. Whatever stopped the container, from the moment
  // the lease moves on nothing of this attempt may be stored.
  const collected = abandoned()
    ? NOTHING_COLLECTED
    : await collectRecord(deps, request, workspace, abandoned, liveFound);

  const conclusion = conclude(
    abandoned(),
    collected.neverStarted,
    stop.reason,
    exit,
    container,
    () => endedWords(proxy, proxyExit),
    () =>
      browser === undefined || browserExit === undefined
        ? ''
        : endedWords(browser.container, browserExit),
  );
  const outcome = decideOutcome(conclusion, request.timeBudgetSeconds);
  // What the record lost, in the words of what refused each part.
  const untiedProblems = [...recordingProblems, ...collected.problems];
  const recordProblems = [
    ...untiedProblems,
    ...networkProblems,
    ...browserProblems,
    ...stateReadProblems,
  ];

  return {
    runId: request.runId,
    containerName,
    workspace,
    outcome,
    observedExitCode: exit.kind === 'exited' ? exit.exitCode : undefined,
    repositoryCommit,
    artifacts: collected.artifacts,
    liveFiles: live.written(),
    imageNotes: collected.notes,
    agentReportedVersion: collected.agentReportedVersion,
    parts: decideParts(applies, {
      problems: untiedProblems,
      networkKilledAtGrace: killedAtGrace(proxyEnd.at, proxyExit),
      killedBeforeCollecting: killedBeforeCollecting(
        stop.reason !== undefined,
        exit,
        collected.sessionCollected,
      ),
      // The image marks the end of copying the session out. A container that
      // ran and left no mark was ended before it got there: by a `docker
      // kill`, or by the removal that follows losing the client read through.
      sessionNeverCollected:
        conclusion.kind !== 'never-started' &&
        collected.sessionCollected === false,
      stateReadNotWritten: stateReadProblems.length > 0,
      browserEndedEarly: browserEnd.at !== undefined,
      browserKilledAtGrace:
        browserExit !== undefined && killedAtGrace(browserEnd.at, browserExit),
      browserRecordingFailed: recordingFailed,
      networkLost: networkProblems.length > 0,
      browserLost: browserProblems.length > 0,
    }),
    failures: failuresOf(conclusion, recordProblems),
  };
}

/** What went wrong on our side: the reason for an ending of ours, and what
 * the record lost, each in the words of what refused. */
function failuresOf(
  conclusion: ContainerConclusion,
  recordProblems: readonly string[],
): Error[] {
  const failures: Error[] = [];
  if (
    conclusion.kind === 'never-started' ||
    conclusion.kind === 'interrupted'
  ) {
    failures.push(conclusion.failure);
  }
  if (recordProblems.length > 0) {
    failures.push(
      new RunRecordError(
        `collecting the run's record failed: ${recordProblems.join('; ')}`,
      ),
    );
  }
  return failures;
}

/**
 * We sent the stop and Docker still had to kill it. That lost the session only
 * if the kill came before the image marked it copied out: one that lands
 * later, while the image writes its patch, cost the record nothing. 143 means
 * the entrypoint finished by itself.
 */
function killedBeforeCollecting(
  stoppedByUs: boolean,
  exit: ContainerExit,
  sessionCollected: boolean | undefined,
): boolean {
  return (
    stoppedByUs &&
    exit.kind === 'exited' &&
    exit.exitCode === 137 &&
    sessionCollected !== true
  );
}

/** What an attempt that stopped being ours collected: nothing, by design. */
const NOTHING_COLLECTED = {
  artifacts: [],
  notes: [],
  agentReportedVersion: undefined,
  neverStarted: undefined,
  sessionCollected: undefined,
  problems: [],
} as const;

/**
 * Everything the run left behind, gathered and stored. Each step can fail
 * without making the others pointless, so each failure becomes a named gap in
 * the record rather than the loss of all of it.
 */
async function collectRecord(
  deps: RunDependencies,
  request: RunRequest,
  workspace: RunWorkspace,
  abandoned: () => boolean,
  /** What the live stage masked, gone from the stored stream it searches. */
  liveFound: ReadonlySet<string>,
): Promise<{
  artifacts: readonly StoredArtifact[];
  notes: readonly string[];
  agentReportedVersion: string | undefined;
  neverStarted: string | undefined;
  /** Absent when the image's files could not be read at all. */
  sessionCollected: boolean | undefined;
  problems: readonly string[];
}> {
  const problems: string[] = [];
  const attempt = async <T>(
    what: string,
    work: () => Promise<T>,
  ): Promise<T | undefined> => {
    try {
      return await work();
    } catch (error: unknown) {
      problems.push(`${what}: ${describe(error)}`);
      return undefined;
    }
  };

  const fromImage = await attempt('reading the image notes', () =>
    deps.readImageNotes(workspace),
  );
  const archive = await attempt('archiving the workspace', () =>
    deps.archiveWorkspace(workspace),
  );
  if (archive?.kind === 'failed') problems.push(archive.reason);

  // Archiving a real repository's tree is seconds to minutes of work before
  // the first byte leaves this host, so the lease can move on inside it. Once
  // it has, uploading would put objects under a prefix no row will ever point
  // at.
  if (abandoned()) return NOTHING_COLLECTED;

  const stored = await attempt('storing the record', () =>
    deps.storeRecord({
      prefix: request.recordPrefix,
      workspace,
      archivePath: archive?.kind === 'archived' ? archive.path : undefined,
      agentRan: true,
      // The upload itself is the long part, and it is the one step that can be
      // cut short while it runs: each object is stored whole or not at all, so
      // stopping between two of them leaves fewer orphans and never half a
      // file.
      stopWhen: abandoned,
      secretValues: [...recordSecretValuesOf(request), ...liveFound],
      placeholder: request.proxy.keySwap?.placeholder,
    }),
  );

  problems.push(...(stored?.problems ?? []));
  // What the image could not copy out is missing from the record just as
  // surely as something we failed to store.
  problems.push(...(fromImage?.collectionProblems ?? []));

  return {
    artifacts: stored?.artifacts ?? [],
    notes: fromImage?.notes ?? [],
    agentReportedVersion: fromImage?.agentReportedVersion,
    neverStarted: fromImage?.neverStarted,
    sessionCollected: fromImage?.sessionCollected,
    problems,
  };
}

function conclude(
  abandoned: boolean,
  neverStarted: string | undefined,
  stoppedByUs: 'budget' | 'shutdown' | 'proxy' | 'browser' | undefined,
  exit: ContainerExit,
  container: Pick<StartedContainer, 'recentErrors' | 'producedOutput'>,
  proxyEnded: () => string,
  browserEnded: () => string,
): ContainerConclusion {
  // Ranked, highest first, and the order is the point.
  //
  // An attempt the run has moved on from produced no result at all,
  // whatever its container's last act was. That outranks the budget: a run
  // stopped at 30 minutes and THEN abandoned is not a time limit anybody
  // should read as one, because nothing of it is kept.
  if (abandoned) return { kind: 'stopped-by-us', reason: 'abandoned' };
  // The image says it never reached the agent. That outranks the budget too:
  // a login that hung until we stopped it still ran no agent, and
  // `time_limit_reached` would claim a limit the run never reached.
  if (neverStarted !== undefined) {
    return neverStartedBecause(`launching the agent failed: ${neverStarted}`);
  }
  // Docker saying the same thing outranks it for the same reason. A container
  // it created and could not start has its reason in Docker's own state; one
  // it never created has it on the client's stderr, because `docker run`
  // explains a refusal there, and inspect can only say there is nothing to
  // inspect.
  if (exit.kind === 'never-started') {
    return neverStartedBecause(
      `starting the agent's container failed: ${exit.dockerError}`,
    );
  }
  if (exit.kind === 'never-created') {
    return neverStartedBecause(
      `starting the agent's container failed: ${
        container.recentErrors().length > 0
          ? container.recentErrors()
          : exit.dockerError
      }`,
    );
  }
  // What we did outranks what we can infer. We know whether we sent the stop;
  // an exit code cannot tell us, because a container we stopped exits 143 when
  // its entrypoint honours SIGTERM, 137 when Docker has to kill it, and 0 when
  // the entrypoint tidies up and returns cleanly -- and an untouched agent
  // produces all three on its own, meaning the opposite thing.
  //
  // A proxy or a browser that ended under the agent is ours as well: the
  // agent's network or browser broke under it, so the stop that followed is
  // never the agent's ending.
  if (stoppedByUs === 'proxy') {
    return interruptedBecause(
      `keeping the network proxy running failed: ${proxyEnded()}`,
    );
  }
  if (stoppedByUs === 'browser') {
    return interruptedBecause(
      `keeping the browser running failed: ${browserEnded()}`,
    );
  }
  if (stoppedByUs !== undefined) {
    return { kind: 'stopped-by-us', reason: stoppedByUs };
  }
  if (exit.kind === 'exited') {
    return {
      kind: 'exited',
      exitCode: exit.exitCode,
      outOfMemory: exit.outOfMemory,
    };
  }
  if (exit.kind === 'still-running') {
    // We stopped reading before it stopped working, which can only have come
    // from our side. Reporting the exit code of a container that has not
    // exited would claim the agent finished a run it is still in.
    return interruptedBecause(
      "reading the agent's container to its end failed: the container outlived the client reading it",
    );
  }
  // A container that wrote a byte to stdout existed, whatever we can find out
  // about it now. Only one that never did can honestly be called one that
  // never started.
  return container.producedOutput()
    ? interruptedBecause(
        `reading how the agent's container ended failed: ${exit.dockerError}`,
      )
    : neverStartedBecause(
        `starting the agent's container failed: ${
          container.recentErrors().length > 0
            ? container.recentErrors()
            : exit.dockerError
        }`,
      );
}

function neverStartedBecause(message: string): ContainerConclusion {
  return { kind: 'never-started', failure: new RunStartError(message) };
}

function interruptedBecause(message: string): ContainerConclusion {
  return { kind: 'interrupted', failure: new RunInterruptedError(message) };
}

interface NetworkProxy {
  readonly kind: 'listening';
  readonly proxy: StartedContainer;
  /** Settles once its lines and error output have been read to the end. */
  readonly recorded: Promise<unknown>;
}

interface RunBrowser {
  readonly kind: 'listening';
  readonly container: StartedContainer;
  /** Settles once its output has been read to the end. */
  readonly recorded: Promise<unknown>;
}

type NotStarted = {
  readonly kind: 'not-started';
  readonly outcome: RunOutcome;
  /** What stopped it, when that was not us. */
  readonly failure?: Error;
};

/**
 * The run's network proxy, before anything else on the run network: it is
 * that network's gateway, so every connection the browser, the setup and the
 * agent make is written down from the first. Its lines are wrapped as the
 * agent's events are, with each one's phase.
 *
 * The rest starts once the proxy has said it is listening, which it says
 * once its CA is in `ca/`. No time limit of its own, as with an image pull:
 * a stop or a lost lease still ends the wait.
 */
async function startNetworkProxy(
  deps: RunDependencies,
  request: RunRequest,
  input: {
    readonly name: string;
    readonly networks: RunNetworks;
    readonly proxyInput: string;
    readonly caDir: string;
    readonly rulesFile: string;
    readonly seenSecretsFile: string;
    readonly record: Writable;
    readonly phases: PhaseTimes;
    readonly keep: (what: string, work: Promise<unknown>) => Promise<void>;
  },
): Promise<NetworkProxy | NotStarted> {
  const proxy = deps.container.startProxy({
    name: input.name,
    image: request.image,
    networks: input.networks,
    gateway: request.gateway,
    proxyInput: input.proxyInput,
    caDir: input.caDir,
    rulesFile: input.rulesFile,
    seenSecretsFile: input.seenSecretsFile,
  });
  const recorded = Promise.all([
    input.keep(
      'network record',
      pipeline(
        proxy.events,
        eventEnvelopeStream(deps.now, input.phases),
        input.record,
      ),
    ),
    // Its error output is operational, never part of the record. Read to the
    // end so the proxy never blocks writing it; its last words are kept in
    // the tail, for when it ends before it should.
    input.keep(
      'network proxy error output',
      pipeline(proxy.errors, proxy.errorTail, discard()),
    ),
  ]);

  const started = await waitForFirstLine(deps, input.name, proxy);
  if (started === 'listening') {
    return { kind: 'listening', proxy, recorded };
  }
  await recorded;
  const exit = await deps.container.readExit(input.name);
  await deps.container.remove(input.name);
  if (deps.abandoned?.aborted === true) {
    return { kind: 'not-started', outcome: ABANDONED };
  }
  if (deps.stopping?.aborted === true) {
    return { kind: 'not-started', outcome: STOPPED };
  }
  return {
    kind: 'not-started',
    outcome: { ending: 'could_not_start', cause: COULD_NOT_START },
    failure: new RunStartError(
      `starting the network proxy failed: ${endedWords(proxy, exit)}`,
    ),
  };
}

/**
 * The run's browser, after the proxy and before the setup and the agent. It
 * says on its first line that its CDP endpoint is up. What it records is
 * written to `browser/` inside it; its stdout and stderr are operational.
 */
async function startBrowser(
  deps: RunDependencies,
  input: {
    readonly name: string;
    readonly image: string;
    readonly network: string;
    readonly dns: string;
    readonly workspace: RunWorkspace;
    readonly keep: (what: string, work: Promise<unknown>) => Promise<void>;
  },
): Promise<RunBrowser | NotStarted> {
  const container = deps.container.startBrowser({
    name: input.name,
    image: input.image,
    network: input.network,
    dns: input.dns,
    caDir: input.workspace.ca,
    browserDir: input.workspace.browser,
  });
  const recorded = Promise.all([
    input.keep('browser output', pipeline(container.events, discard())),
    input.keep(
      'browser error output',
      pipeline(container.errors, container.errorTail, discard()),
    ),
  ]);

  const started = await waitForFirstLine(deps, input.name, container);
  if (started === 'listening') {
    return { kind: 'listening', container, recorded };
  }
  await recorded;
  const exit = await deps.container.readExit(input.name);
  await deps.container.remove(input.name);
  if (deps.abandoned?.aborted === true) {
    return { kind: 'not-started', outcome: ABANDONED };
  }
  if (deps.stopping?.aborted === true) {
    return { kind: 'not-started', outcome: STOPPED };
  }
  return {
    kind: 'not-started',
    outcome: { ending: 'could_not_start', cause: BROWSER_DID_NOT_START },
    failure: new BrowserStartError(
      `starting the browser failed: ${endedWords(container, exit)}`,
    ),
  };
}

/**
 * Waits for a container's first line, its end, or the attempt ending early.
 * One stopped early has finished by the time this returns.
 */
export async function waitForFirstLine(
  deps: Pick<
    RunDependencies,
    'container' | 'abandoned' | 'stopping' | 'stopGraceSeconds'
  >,
  name: string,
  container: StartedContainer,
): Promise<'listening' | 'ended' | 'stopped'> {
  const endedEarly = AbortSignal.any(
    [deps.abandoned, deps.stopping].filter((signal) => signal !== undefined),
  );
  const started = await Promise.race([
    container.firstOutput.then(() => 'listening' as const),
    container.finished.then(() => 'ended' as const),
    aborted(endedEarly).then(() => 'stopped' as const),
  ]);
  if (started === 'stopped') {
    void deps.container.stop(name, deps.stopGraceSeconds);
    // A stop sent before Docker has the container finds nothing to stop, and
    // the container then starts anyway and would run for ever: it is stopped
    // again once it says it is up.
    void container.firstOutput.then(() =>
      deps.container.stop(name, deps.stopGraceSeconds),
    );
  }
  if (started !== 'listening') await container.finished;
  return started;
}

/**
 * Stopped after the agent, with the same grace: the proxy writes the
 * connections still open and the lookups never answered before it exits; the
 * browser finishes its video and flushes its logs. One that already ended is
 * only read back.
 */
export async function finishContainer(
  deps: Pick<RunDependencies, 'container' | 'stopGraceSeconds'>,
  name: string,
  started: { readonly recorded: Promise<unknown> } & (
    | { readonly proxy: StartedContainer }
    | { readonly container: StartedContainer }
  ),
  endedEarlyAt: Date | undefined,
): Promise<ContainerExit> {
  const container = 'proxy' in started ? started.proxy : started.container;
  if (endedEarlyAt === undefined) {
    await deps.container.stop(name, deps.stopGraceSeconds);
  }
  await container.finished;
  await started.recorded;
  const exit = await deps.container.readExit(name);
  await deps.container.remove(name);
  return exit;
}

/**
 * What went wrong with a container beside the agent, from how it ended.
 * Stopped by us after the agent, it exits 0 having written everything; killed
 * at the end of its grace, it never finished, which its part says in a
 * sentence of its own (`killedAtGrace`).
 */
function describeEnding(
  what: string,
  endedEarlyAt: Date | undefined,
  exit: ContainerExit,
  container: Pick<StartedContainer, 'recentErrors'>,
): string[] {
  if (endedEarlyAt !== undefined) {
    return [
      `the ${what} stopped at ${endedEarlyAt.toISOString()}, before the agent did: ${endedWords(container, exit)}`,
    ];
  }
  if (
    exit.kind === 'exited' &&
    (exit.exitCode === 0 || exit.exitCode === 137)
  ) {
    return [];
  }
  return [`the ${what} ended badly: ${endedWords(container, exit)}`];
}

function killedAtGrace(
  endedEarlyAt: Date | undefined,
  exit: ContainerExit,
): boolean {
  return (
    endedEarlyAt === undefined &&
    exit.kind === 'exited' &&
    exit.exitCode === 137
  );
}

/** How a container ended, in its own words when it left any, else Docker's. */
export function endedWords(
  container: Pick<StartedContainer, 'recentErrors'>,
  exit: ContainerExit,
): string {
  const words = container.recentErrors();
  if (words.length > 0) return words;
  switch (exit.kind) {
    case 'exited':
      return `it exited ${String(exit.exitCode)}`;
    case 'still-running':
      return 'its container outlived the client reading it';
    case 'never-started':
    case 'never-created':
    case 'unknown':
      return exit.dockerError;
  }
}

/** Settles when the signal aborts, including one that already has. */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

/** Where output nobody keeps goes, read to the end. */
export function discard(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
