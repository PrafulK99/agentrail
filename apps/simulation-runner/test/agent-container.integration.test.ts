import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest';

import {
  createContainerRuntime,
  sweepOrphanedContainers,
  type ContainerRuntime,
} from '../src/container/agent-container.js';
import {
  executeRun,
  type RunRecordDestinations,
  type RunResult,
} from '../src/execution/execute-run.js';
import { COULD_NOT_START, INTERRUPTED } from '../src/execution/run-outcome.js';
import {
  createRunWorkspace,
  type RunWorkspace,
} from '../src/execution/run-workspace.js';
import { readImageNotes } from '../src/record/image-notes.js';
import { createRecordWriter } from '../src/record/record-writer.js';
import { archiveWorkspace } from '../src/record/workspace-archive.js';
import { liveLogIn } from './support/memory-live-store.js';
import { removeRunFolder } from './support/run-folders.js';
import {
  runnerDockerCli,
  type RunnerDockerCli,
} from './support/runner-docker-cli.js';
import { ownedRuntime, testNetworks } from './support/test-networks.js';
import { prebuiltImage } from './support/prebuilt-image.js';

/** This suite's own `10.231.0.0/16`, apart from every other suite's. */
const networks = testNetworks(231);

/**
 * The container runtime against a real Docker daemon: what `docker run`, its
 * client and `inspect` actually do when a run goes wrong outside the agent. A
 * fake described states Docker cannot produce, which is how each of these got
 * past the unit tests.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`. A daemon
 * that answers and cannot build or run these images fails.
 */

/**
 * Every image and container this file makes is named under this, so it never
 * touches a developer's own images or a runner's `argus-run-*` containers.
 */
const OWNED = 'argus-test-runner';
/**
 * The run images' own base, built here as the image tests build it: every run
 * now starts its network proxy from the run's own image, and the proxy lives
 * in the base.
 */
const BASE = `${OWNED}/run-base:test`;
const MISSING_ENTRYPOINT = `${OWNED}/missing-entrypoint:test`;
/**
 * Stands in for an agent: prints one event, sleeps, and leaves a mark if a
 * signal ever reaches it. It creates `/output/session` at the start, as both
 * run images do, and never marks it collected.
 */
const SLEEPER = `${OWNED}/sleeper:test`;
const SLEEPER_SCRIPT = [
  'mkdir -p /output/session',
  "trap 'echo signalled >/output/signalled; exit 42' INT TERM",
  `echo '{"type":"started"}'`,
  'sleep "$SLEEP_SECONDS" &',
  'wait',
].join('\n');

const PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const RUNTIME_URL = pathToFileURL(
  resolve(PACKAGE_ROOT, 'src/container/agent-container.ts'),
).href;

function docker(
  argv: readonly string[],
  input?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn('docker', [...argv], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', fail);
    child.on('close', (code) => {
      done({ code, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

/** The one probe whose failure may skip: a daemon that is not there. */
async function dockerUnavailable(): Promise<string | undefined> {
  try {
    const daemon = await docker(['version', '--format', '{{.Server.Version}}']);
    if (daemon.code === 0) return undefined;
    return (
      daemon.stderr.trim() || `docker version exited ${String(daemon.code)}`
    );
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

const unavailable = await dockerUnavailable();
/** The client the runtime drives Docker with, as a deployed runner's does. */
let client: RunnerDockerCli;

async function build(tag: string, dockerfile: string): Promise<void> {
  const built = await docker(['build', '--tag', tag, '-'], dockerfile);
  if (built.code !== 0) {
    throw new Error(`docker build ${tag} failed:\n${built.stderr}`);
  }
}

beforeAll(async () => {
  if (unavailable !== undefined) return;
  client = await runnerDockerCli();
  await prebuiltImage('base', BASE);
  await build(
    MISSING_ENTRYPOINT,
    `FROM ${BASE}\nENTRYPOINT ["/nonexistent-entrypoint"]\n`,
  );
  await build(
    SLEEPER,
    `FROM ${BASE}\nENTRYPOINT ${JSON.stringify(['bash', '-c', SLEEPER_SCRIPT])}\n`,
  );
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await docker(['image', 'rm', MISSING_ENTRYPOINT, SLEEPER]);
  await client.dispose();
});

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

const roots: string[] = [];
const containers: string[] = [];
afterEach(async () => {
  await Promise.all(
    containers.splice(0).map((name) => docker(['rm', '--force', name])),
  );
  await Promise.all(roots.splice(0).map((root) => removeRunFolder(root, BASE)));
});

async function newRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-container-test-'));
  roots.push(root);
  return root;
}

/** A container name this file owns, removed after each test. */
function owned(name: string): string {
  const renamed = name.replace(/^argus-run-/, `${OWNED}-`);
  if (!containers.includes(renamed)) containers.push(renamed);
  return renamed;
}

/** What a run has written to `path` so far: nothing, until the run opens it. */
async function readSoFar(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return '';
    throw error;
  }
}

/** What the attempt would log and report: our failures, in their own words. */
function reported(result: RunResult): string {
  return result.failures.map((failure) => failure.message).join('\n');
}

/**
 * The whole sequence, against the real runtime, readers and record writer.
 * The runtime is only renamed through, so every container it starts is one
 * this file owns.
 */
async function runThrough(input: {
  readonly runRoot: string;
  readonly executionId: string;
  readonly image: string;
  readonly environment?: Record<string, string>;
  /** Replaces the container's `/input` bind source. */
  readonly inputSource?: string;
}): Promise<RunResult> {
  const runtime = createContainerRuntime(
    client.binary,
    {
      command: () => undefined,
      problem: () => undefined,
    },
    'test-runner@http://127.0.0.1:3001',
  );
  const owning = ownedRuntime(runtime, owned);
  const container: ContainerRuntime = {
    ...owning,
    start: (request) =>
      owning.start({
        ...request,
        workspace: {
          ...request.workspace,
          input: input.inputSource ?? request.workspace.input,
        },
      }),
  };
  const store = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('simulation-records'),
    rootDirectory: join(input.runRoot, 'blobs'),
  });

  return executeRun(
    {
      runRoot: input.runRoot,
      container,
      openRecord: (workspace) => Promise.resolve(recordIn(workspace)),
      readImageNotes,
      archiveWorkspace,
      openLiveLog: liveLogIn(store),
      storeRecord: createRecordWriter(store),
      readOverlay: () =>
        Promise.reject(new Error('no run in this file has an overlay')),
      browserImage: undefined,
      stopGraceSeconds: 2,
      now: () => new Date(),
      onStage: () => undefined,
    },
    {
      runId: 'run',
      executionId: input.executionId,
      promptText: 'p',
      image: input.image,
      model: 'm',
      environment: input.environment ?? {},
      // Nothing here calls a gateway; any address the proxy can look up.
      gateway: { host: '127.0.0.1', port: 9 },
      repository: undefined,
      timeBudgetSeconds: 120,
      recordPrefix: `records/run/${input.executionId}/`,
      livePrefix: `live/run/${input.executionId}/`,
      overlayKey: undefined,
      mcpConfig: undefined,
      browserSetup: undefined,
      proxy: NO_SETUP,
      secretValues: [],
    },
  );
}

/** A proxy with nothing to swap, seed, sign in to or read. */
const NO_SETUP = {
  personaBaseUrl: 'http://127.0.0.1:9/r/token',
  productHosts: [],
  rules: [],
  seedRequests: [],
  stateReads: [],
};

/** The run's record files, in its own folder, as `composition.ts` opens them. */
function recordIn(workspace: RunWorkspace): RunRecordDestinations {
  return {
    events: createWriteStream(join(workspace.root, 'stream.jsonl')),
    errors: createWriteStream(join(workspace.root, 'stderr.log')),
    network: createWriteStream(join(workspace.root, 'network.jsonl')),
    setup: () => createWriteStream(join(workspace.root, 'setup.jsonl')),
    stateRead: () => createWriteStream(join(workspace.root, 'state-read.json')),
  };
}

/**
 * Starts a container through the runtime in a process of its own, the way
 * the runner sits in a terminal's foreground process group, and handles
 * SIGINT the way the runner's shutdown does: by draining rather than dying.
 * Prints `running` once the container has said something, then how it ended.
 */
const DRIVER = `
const { createContainerRuntime } = await import(process.env.ARGUS_TEST_RUNTIME);
const request = JSON.parse(process.env.ARGUS_TEST_REQUEST);
process.on('SIGINT', () => {});
const runtime = createContainerRuntime(process.env.ARGUS_TEST_DOCKER, {
  command() {},
  problem(line) { console.error(line); },
}, 'test-runner@http://127.0.0.1:3001');
const proxy = runtime.startProxy({
  name: request.proxy,
  image: request.image,
  networks: request.networks,
  gateway: { host: '127.0.0.1', port: 9 },
  proxyInput: JSON.stringify(request.proxyInput),
  caDir: request.workspace.ca,
});
proxy.events.resume();
proxy.errors.resume();
await proxy.firstOutput;
const address = await runtime.addressOn(request.proxy, request.networks.run.name);
const started = runtime.start({
  name: request.name,
  image: request.image,
  workspace: request.workspace,
  environment: request.environment,
  network: request.networks.run.name,
  dns: address.address,
});
started.events.once('data', () => console.log('running'));
started.errors.resume();
await started.finished;
console.log(JSON.stringify(await runtime.readExit(request.name)));
await runtime.remove(request.name);
await runtime.stop(request.proxy, 2);
await proxy.finished;
await runtime.remove(request.proxy);
`;

describe('the container runtime against a real daemon', () => {
  it('keeps a Ctrl-C at the runner away from the container', async () => {
    const workspace = await createRunWorkspace(await newRoot(), 'run', {
      promptText: 'p',
      model: 'm',
      mcpConfig: undefined,
    });
    const name = owned(`argus-run-interrupt-${String(process.pid)}`);
    const proxy = owned(`${name}-proxy`);
    const runNetworks = await networks.create({
      run: `${name}-network`,
      outside: `${name}-outside`,
    });
    onTestFinished(() =>
      networks.remove([runNetworks.run.name, runNetworks.outside.name]),
    );
    const driver = spawn(
      process.execPath,
      ['--import', 'tsx/esm', '--input-type=module', '-e', DRIVER],
      {
        cwd: PACKAGE_ROOT,
        detached: true,
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env,
          ARGUS_TEST_RUNTIME: RUNTIME_URL,
          ARGUS_TEST_DOCKER: client.binary,
          ARGUS_TEST_REQUEST: JSON.stringify({
            name,
            image: SLEEPER,
            workspace,
            environment: { SLEEP_SECONDS: '4' },
            proxy,
            networks: runNetworks,
            proxyInput: NO_SETUP,
          }),
        },
      },
    );
    const lines = jsonLines(driver.stdout)[Symbol.asyncIterator]();

    expect((await lines.next()).value).toBe('running');
    // What a Ctrl-C at a terminal does: SIGINT to the whole foreground
    // process group, which holds the docker client as well as the runner.
    // Never to group 0, which is this process's own.
    const group = driver.pid;
    if (group === undefined) throw new Error('the driver has no pid');
    process.kill(-group, 'SIGINT');

    // The container ran out its own time instead of being ended by a signal
    // nobody in the runner sent it.
    const ended: unknown = JSON.parse(String((await lines.next()).value));
    expect(ended).toEqual({ kind: 'exited', exitCode: 0, outOfMemory: false });
    await expect(stat(join(workspace.output, 'signalled'))).rejects.toThrow(
      'ENOENT',
    );
    // It removes its own container on the way out.
    await once(driver, 'close');
  }, 60_000);

  it('ends a container Docker created and could not start as could_not_start, in Docker words', async () => {
    const result = await runThrough({
      runRoot: await newRoot(),
      executionId: `never-started-${String(process.pid)}`,
      image: MISSING_ENTRYPOINT,
    });

    // Docker writes 127 into the exit code for this; read alone, that is
    // `agent_failed`, final, for an agent that never ran.
    expect(result.outcome).toEqual({
      ending: 'could_not_start',
      cause: COULD_NOT_START,
    });
    expect(reported(result)).toContain('/nonexistent-entrypoint');
  }, 60_000);

  it('ends a container Docker refused to create as could_not_start, in its own words', async () => {
    const result = await runThrough({
      runRoot: await newRoot(),
      executionId: `never-created-${String(process.pid)}`,
      image: SLEEPER,
      inputSource: `/nonexistent-${OWNED}-bind-source`,
    });

    // `docker run` refuses on its own stderr; inspect afterwards can only say
    // there is no such object.
    expect(result.outcome).toEqual({
      ending: 'could_not_start',
      cause: COULD_NOT_START,
    });
    expect(reported(result)).toContain('bind source path does not exist');
  }, 60_000);

  it('calls the record incomplete when the client dies before the session is collected', async () => {
    const runRoot = await newRoot();
    const executionId = `client-killed-${String(process.pid)}`;
    const running = runThrough({
      runRoot,
      executionId,
      image: SLEEPER,
      environment: { SLEEP_SECONDS: '60' },
    });

    // Once the container has said something, kill the docker client the
    // runtime is reading through, and nothing else.
    const stream = join(runRoot, executionId, 'stream.jsonl');
    while ((await readSoFar(stream)).length === 0) {
      await delay(100);
    }
    const client = await new Promise<string>((done) => {
      const pgrep = spawn(
        'pgrep',
        ['-f', '--', `run --name ${OWNED}-${executionId} `],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      );
      let out = '';
      pgrep.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      pgrep.on('close', () => {
        done(out.trim());
      });
    });
    expect(client).toMatch(/^\d+$/);
    process.kill(Number(client), 'SIGKILL');

    const result = await running;
    expect(result.outcome).toEqual({
      ending: 'interrupted',
      cause: INTERRUPTED,
    });
    expect(reported(result)).toContain(
      'the container outlived the client reading it',
    );
    // The session directory is there, created at the start; the mark that
    // says it was filled is not.
    expect(result.parts.session).toEqual({
      state: 'incomplete',
      note: "The agent's session was never collected.",
    });
  }, 60_000);
});

describe("the workflow's overlay, committed in the run image", () => {
  /** A tar of `files` on this host, as the record bucket holds an overlay. */
  async function overlayTar(
    root: string,
    name: string,
    files: Record<string, string>,
  ): Promise<string> {
    const from = join(root, `${name}-files`);
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(from, path, '..'), { recursive: true });
      await writeFile(join(from, path), text);
    }
    const tar = join(root, `${name}.tar`);
    const made = await new Promise<number | null>((done, fail) => {
      // No macOS resource forks in the tar: the overlay holds files only.
      const child = spawn('tar', ['-cf', tar, '-C', from, '.'], {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
        stdio: 'ignore',
      });
      child.on('error', fail);
      child.on('close', done);
    });
    if (made !== 0) throw new Error(`tar exited ${String(made)}`);
    return tar;
  }

  // Fails if someone drops the `git init` for a run with no starter, the
  // `git add --all` before the commit, the hooks path that keeps the
  // repository's own prepare-commit-msg hook from running, or `--allow-empty`
  // for an overlay that changes nothing: each way no commit is made, and the
  // run could never start.
  it('commits each overlay as one commit, over no starter, over a commit, past a hook, and when it changes nothing', async () => {
    const root = await newRoot();
    const workspace = await createRunWorkspace(root, 'overlay', {
      promptText: 'p',
      model: 'm',
      mcpConfig: undefined,
    });
    const runtime = createContainerRuntime(
      client.binary,
      {
        command: () => undefined,
        problem: () => undefined,
      },
      'test-runner@http://127.0.0.1:3001',
    );

    const first = await runtime.commitOverlay({
      image: BASE,
      workspace,
      overlay: await overlayTar(root, 'first', { 'README.md': 'starter\n' }),
    });
    const second = await runtime.commitOverlay({
      image: BASE,
      workspace,
      overlay: await overlayTar(root, 'second', {
        'src/payout.ts': 'export const amount = 100;\n',
      }),
    });

    // A repository whose own hook refuses every commit, as a commitizen
    // hook reading a terminal does in a container with none.
    const hooked = await docker([
      'run',
      '--rm',
      '--user',
      '10001:10001',
      '--volume',
      `${workspace.code}:/workspace`,
      '--entrypoint',
      'bash',
      BASE,
      '-c',
      "printf '#!/bin/sh\\nexit 1\\n' >/workspace/.git/hooks/prepare-commit-msg && chmod +x /workspace/.git/hooks/prepare-commit-msg",
    ]);
    expect(hooked.code).toBe(0);
    const third = await runtime.commitOverlay({
      image: BASE,
      workspace,
      overlay: await overlayTar(root, 'third', { 'README.md': 'starter\n' }),
    });

    // Whole, so a failure shows Docker's own words.
    for (const committed of [first, second, third]) {
      expect(committed).toEqual({
        kind: 'committed',
        commit: expect.any(String) as unknown,
      });
    }
    const log = await docker([
      'run',
      '--rm',
      '--user',
      '10001:10001',
      '--volume',
      `${workspace.code}:/workspace`,
      '--entrypoint',
      'git',
      BASE,
      '-C',
      '/workspace',
      'log',
      '--format=%H %an',
      '--name-only',
    ]);
    const commit = (kind: typeof first) =>
      kind.kind === 'committed' ? kind.commit : 'none';
    expect(log.stdout.trim().split('\n')).toEqual([
      `${commit(third)} Agentrail`,
      `${commit(second)} Agentrail`,
      '',
      'src/payout.ts',
      `${commit(first)} Agentrail`,
      '',
      'README.md',
    ]);
  }, 120_000);
});

/**
 * An overlay with one member a well-formed overlay never has, made with
 * Python's own tar writer: a host's `tar` will not write most of them. Each
 * also holds a plain file, so a refusal that unpacked part of it shows.
 */
const REFUSED_OVERLAY_SCRIPT = `
import io, sys, tarfile
path, shape = sys.argv[1], sys.argv[2]
def add(overlay, name, text=b"planted\\n", **fields):
    member = tarfile.TarInfo(name)
    for key, value in fields.items():
        setattr(member, key, value)
    member.size = 0 if member.type != tarfile.REGTYPE else len(text)
    overlay.addfile(member, io.BytesIO(text) if member.type == tarfile.REGTYPE else None)
with tarfile.open(path, "w") as overlay:
    add(overlay, "README.md", b"Mailer starter\\n")
    if shape == "absolute":
        add(overlay, "/tmp/planted")
    elif shape == "dotdot":
        add(overlay, "../planted")
    elif shape == "symlink":
        add(overlay, "config", type=tarfile.SYMTYPE, linkname="/output")
        add(overlay, "config/planted")
    elif shape == "hardlink":
        add(overlay, "passwd", type=tarfile.LNKTYPE, linkname="/etc/passwd")
`;

describe('an overlay the run image refuses to unpack', () => {
  // Fails if someone drops a shape from commit_overlay's check: a link to
  // /output (the run's folder on the host) or a path outside the project
  // could then write outside /workspace, and the overlay would be committed.
  it.each([
    ['absolute', '/tmp/planted: a path outside the project'],
    ['dotdot', '../planted: a path outside the project'],
    ['symlink', 'config: a link'],
    ['hardlink', 'passwd: a link'],
  ])(
    'refuses a %s member, and unpacks nothing',
    async (shape, said) => {
      const root = await newRoot();
      const workspace = await createRunWorkspace(root, `refused-${shape}`, {
        promptText: 'p',
        model: 'm',
        mcpConfig: undefined,
      });
      const overlay = join(root, `${shape}.tar`);
      const made = await new Promise<number | null>((done, fail) => {
        const child = spawn(
          'python3',
          ['-I', '-c', REFUSED_OVERLAY_SCRIPT, overlay, shape],
          { stdio: 'inherit' },
        );
        child.on('error', fail);
        child.on('close', done);
      });
      expect(made).toBe(0);
      const runtime = createContainerRuntime(
        client.binary,
        {
          command: () => undefined,
          problem: () => undefined,
        },
        'test-runner@http://127.0.0.1:3001',
      );

      const committed = await runtime.commitOverlay({
        image: BASE,
        workspace,
        overlay,
      });

      expect(committed).toEqual({ kind: 'refused', members: said });
      // Nothing unpacked, not even the plain file beside it.
      expect(await readdir(workspace.code)).toEqual([]);
      expect(await readdir(workspace.output)).not.toContain('planted');
    },
    120_000,
  );
});

describe("a run's two networks", () => {
  // Fails if someone gives every run network one fixed subnet (two runs on
  // one host then cannot both start: Docker refuses the overlap), reads the
  // gateway from anywhere but the network Docker made, or leaves the run
  // network behind when the outside network cannot be made.
  it('gives two runs on one host their own subnets, and leaves nothing when the second network fails', async () => {
    const runtime = createContainerRuntime(
      client.binary,
      {
        command: () => undefined,
        problem: () => undefined,
      },
      'test-runner@http://127.0.0.1:3001',
    );
    const pid = String(process.pid);
    const names = (run: string) => ({
      run: `${OWNED}-${run}-${pid}-network`,
      outside: `${OWNED}-${run}-${pid}-outside`,
    });
    const first = await runtime.createRunNetworks(names('first'));
    const second = await runtime.createRunNetworks(names('second'));
    onTestFinished(async () => {
      for (const created of [first, second]) {
        if (created.kind === 'created') {
          await runtime.removeNetworks([
            created.networks.run.name,
            created.networks.outside.name,
          ]);
        }
      }
    });
    if (first.kind !== 'created' || second.kind !== 'created') {
      throw new Error(JSON.stringify([first, second]));
    }
    const subnets = [first, second].flatMap(({ networks: made }) => [
      made.run.subnet,
      made.outside.subnet,
    ]);
    expect(new Set(subnets).size).toBe(4);
    for (const made of [first.networks.run, second.networks.run]) {
      const [prefix] = made.subnet.split('.');
      expect(made.gateway.startsWith(`${prefix ?? ''}.`)).toBe(true);
    }

    // The outside network's name is taken, so it cannot be made.
    const clash = {
      run: `${OWNED}-clash-${pid}-network`,
      outside: first.networks.outside.name,
    };
    const failed = await runtime.createRunNetworks(clash);
    expect(failed).toMatchObject({ kind: 'failed' });
    const left = await docker(['network', 'inspect', clash.run]);
    expect(left.code).not.toBe(0);
  }, 120_000);
});

describe('the startup sweep against a real daemon', () => {
  // Fails if the runtime stops labelling the containers or networks it
  // makes, or the sweep's label filter stops matching what Docker stores: a
  // second runner on the same Docker would lose its live runs at this one's
  // start, or this one would never remove what its killed predecessor left.
  // The names are `argus-run-*` and an inspection's `argus-inspect-*`, as the
  // sweep reads them, so Docker is what shows that its two name filters
  // add up rather than narrow; each owner is this process's alone, so the
  // sweep can reach nothing else on the host.
  it('removes only the run containers and networks its own runner made', async () => {
    const pid = String(process.pid);
    const quiet = { command: () => undefined, problem: () => undefined };
    const runner = (who: string) => {
      const name = `argus-run-sweep-${who}-${pid}`;
      return {
        runtime: createContainerRuntime(
          client.binary,
          quiet,
          `sweep-${who}-${pid}@http://127.0.0.1:1`,
        ),
        owner: `sweep-${who}-${pid}@http://127.0.0.1:1`,
        container: name,
        networks: { run: `${name}-network`, outside: `${name}-outside` },
        inspection: `argus-inspect-sweep-${who}-${pid}-outside`,
      };
    };
    const ours = runner('ours');
    const theirs = runner('theirs');
    onTestFinished(async () => {
      for (const each of [ours, theirs]) {
        await docker(['rm', '--force', each.container]);
        for (const name of [...Object.values(each.networks), each.inspection])
          await docker(['network', 'rm', name]);
      }
    });
    for (const each of [ours, theirs]) {
      const made = await each.runtime.createRunNetworks(each.networks);
      expect(made).toMatchObject({ kind: 'created' });
      expect(
        await each.runtime.createOutsideNetwork(each.inspection),
      ).toMatchObject({ kind: 'created' });
      const workspace = await createRunWorkspace(await newRoot(), 'run', {
        promptText: 'p',
        model: 'm',
        mcpConfig: undefined,
      });
      // Left running, as a killed runner leaves its runs.
      const started = each.runtime.start({
        name: each.container,
        image: SLEEPER,
        workspace,
        environment: { SLEEP_SECONDS: '60' },
        network: each.networks.run,
        dns: '127.0.0.11',
      });
      started.events.resume();
      started.errors.pipe(started.errorTail).resume();
      await started.firstOutput;
    }

    const swept = await sweepOrphanedContainers(client.binary, ours.owner);

    expect(swept.problems).toEqual([]);
    expect([...swept.removed].sort()).toEqual(
      [ours.container, ...Object.values(ours.networks), ours.inspection].sort(),
    );
    expect((await docker(['inspect', theirs.container])).code).toBe(0);
    for (const name of [...Object.values(theirs.networks), theirs.inspection])
      expect((await docker(['network', 'inspect', name])).code).toBe(0);
  }, 120_000);
});
