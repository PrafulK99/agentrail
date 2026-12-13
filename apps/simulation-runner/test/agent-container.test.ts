import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createContainerRuntime,
  runnerOwner,
  sweepOrphanedContainers,
  type StartedContainer,
} from '../src/container/agent-container.js';

/**
 * How the runtime reports a `docker` that failed, against a stand-in for the
 * binary. A real daemon does not fail on cue, and the sweep pointed at one
 * would remove every `argus-run-*` container on it, whoever started them.
 */

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** A `docker` that answers from a shell script. */
async function standInDocker(script: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'argus-docker-stand-in-'));
  roots.push(root);
  const path = join(root, 'docker');
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
  return path;
}

/** This runner, as `runnerOwner` names it from its settings. */
const OWNER = 'runner@http://127.0.0.1:3001';

describe('sweeping orphaned containers at startup', () => {
  // A stand-in that lists as Docker does: `--filter label=<key>=<value>`
  // keeps only what carries that label, and an inspection's browser and
  // network are listed only when `name=^argus-inspect-` is asked for.
  // `argus-run-c` and its networks are another runner's on the same Docker
  // -- a second local stack's, whose runs are live.
  const LISTS_BY_OWNER = `owned() { case " $* " in
    *" label=argus.runner=${OWNER} "*) printf "$1" ;;
    *" label="*) ;;
    *) printf "$1$2" ;;
  esac; }
inspecting() { case " $* " in *" name=^argus-inspect- "*) return 0 ;; esac; return 1; }
case "$1" in
  ps) case " $* " in
        *" --quiet "*) printf '3f2a1c\\n9b1c4d\\n' ;;
        *) inspecting "$@" && owned 'argus-inspect-d\\n' '' "$@"
           owned 'argus-run-a\\nargus-run-b\\n' 'argus-run-c\\n' "$@" ;;
      esac ;;
  rm) [ "$3" = argus-run-a ] && exit 0
      [ "$3" = argus-run-c ] && exit 0
      [ "$3" = argus-inspect-d ] && exit 0
      kill -KILL $$ ;;
  network) [ "$2" = ls ] || exit 0
      inspecting "$@" && owned 'argus-inspect-d-outside\\n' '' "$@"
      owned 'argus-run-a-network\\nargus-run-a-outside\\n' 'argus-run-c-network\\n' "$@"
      exit 0 ;;
esac`;

  it('names what it removed, and reports what it could not remove', async () => {
    // Docker 29 lists ids rather than names when it is given both `--quiet`
    // and `--format`, and so does this.
    const docker = await standInDocker(LISTS_BY_OWNER);

    const swept = await sweepOrphanedContainers(docker, OWNER);
    // Fails if someone stops sweeping the run networks a killed runner left,
    // sweeps by name alone and removes another runner's live run, or narrows
    // the sweep back to runs and leaves a killed inspection's browser
    // running, signed in to the customer's server.
    expect(swept.removed).toEqual([
      'argus-inspect-d',
      'argus-run-a',
      'argus-inspect-d-outside',
      'argus-run-a-network',
      'argus-run-a-outside',
    ]);
    expect(swept.problems).toMatchObject([
      {
        name: 'DockerCommandError',
        message:
          'removing an orphaned container failed: docker was killed by SIGKILL',
        container: 'argus-run-b',
      },
    ]);
  });

  it('is the same runner on every start, and another runner on another control plane', () => {
    // Fails if the owner takes in something that changes per process, such
    // as the boot id in the runner's reported id: a restarted runner would
    // then never sweep what its killed predecessor left.
    expect(
      runnerOwner({
        AGENTRAIL_RUNNER_ID: 'runner',
        AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3001',
      }),
    ).toBe(OWNER);
    expect(
      runnerOwner({
        AGENTRAIL_RUNNER_ID: 'runner',
        AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3011',
      }),
    ).not.toBe(OWNER);
  });
});

describe('a docker command that fails', () => {
  const problemsOf = (dockerBinary: string) => {
    const problems: Error[] = [];
    const runtime = createContainerRuntime(
      dockerBinary,
      {
        command: () => undefined,
        problem: (error) => problems.push(error),
      },
      OWNER,
    );
    return { runtime, problems };
  };

  /**
   * Every stop is fired and left, the budget's included, so a stop that
   * rejected was swallowed and the container ran on unreported. An empty
   * binary name makes the spawn throw before any process exists, as a host
   * out of file descriptors does.
   */
  it('reports a stop that could not even be started, rather than rejecting', async () => {
    const { runtime, problems } = problemsOf('');

    await runtime.stop('argus-run-x', 1);

    expect(problems).toMatchObject([
      {
        name: 'DockerCommandError',
        message: expect.stringMatching(
          /^stopping the container failed: .*cannot be empty/,
        ) as string,
        container: 'argus-run-x',
      },
    ]);
  });
});

describe('the containers on the run network', () => {
  const NETWORKS = {
    run: {
      name: 'argus-run-x-network',
      subnet: '10.77.0.0/24',
      gateway: '10.77.0.1',
    },
    outside: {
      name: 'argus-run-x-outside',
      subnet: '10.78.0.0/24',
      gateway: '10.78.0.1',
    },
  };

  /** The argv and environment a stand-in `docker` was started with. */
  async function recorded(
    start: (
      runtime: ReturnType<typeof createContainerRuntime>,
    ) => StartedContainer,
  ): Promise<{ argv: string[]; environment: string }> {
    const root = await mkdtemp(join(tmpdir(), 'argus-docker-argv-'));
    roots.push(root);
    const argvFile = join(root, 'argv');
    const envFile = join(root, 'env');
    const docker = await standInDocker(
      `printf '%s\\n' "$@" > '${argvFile}'; env > '${envFile}'`,
    );
    const runtime = createContainerRuntime(
      docker,
      { command: () => undefined, problem: () => undefined },
      OWNER,
      ['app.directus.lab:172.17.0.2'],
    );
    const started = start(runtime);
    started.events.resume();
    started.errors.pipe(started.errorTail).resume();
    await started.finished;
    return {
      argv: (await readFile(argvFile, 'utf8')).split('\n'),
      environment: await readFile(envFile, 'utf8'),
    };
  }

  const startAgent = (runtime: ReturnType<typeof createContainerRuntime>) =>
    runtime.start({
      name: 'argus-run-x',
      image: 'argus/run-codex:local',
      workspace: {
        root: '/runs/x',
        input: '/runs/x/input',
        code: '/runs/x/workspace',
        home: '/runs/x/home',
        output: '/runs/x/output',
        ca: '/runs/x/ca',
        browser: '/runs/x/browser',
      },
      environment: { OPENAI_API_KEY: 'sk-argus-a-run-token' },
      network: NETWORKS.run.name,
      dns: '10.77.0.2',
    });

  /**
   * The journey lab's runs reach its site by name. The agent's container no
   * longer shares the proxy's hosts file, so each container gets the names
   * itself. Dropped, a run resolves them through DNS, misses the site, and
   * the round records nothing.
   */
  // Fails if someone drops the owner label from the agent's container: the
  // startup sweep finds a killed runner's containers by it, and would leave
  // this one running with its credential.
  it("labels the agent's container with its runner", async () => {
    const { argv } = await recorded(startAgent);
    const at = argv.indexOf('--label');
    expect(argv.slice(at, at + 2)).toEqual([
      '--label',
      `argus.runner=${OWNER}`,
    ]);
  });

  // Fails if someone drops the extra hosts from the agent's container.
  it("sets each extra host on the agent's container", async () => {
    const { argv } = await recorded(startAgent);
    const at = argv.indexOf('--add-host');
    expect(argv.slice(at, at + 2)).toEqual([
      '--add-host',
      'app.directus.lab:172.17.0.2',
    ]);
  });

  /**
   * The agent's root may do anything its container allows (runtime LLD
   * 5.1): with NET_RAW it sends raw packets past the proxy's redirect, with
   * NET_ADMIN it changes its own route, and with Docker's resolver alone its
   * lookups leave unrecorded.
   */
  // Fails if someone gives the agent NET_ADMIN, keeps Docker's default
  // NET_RAW, drops `--dns`, or puts it back in the proxy's namespace.
  it('puts the agent on the run network with the proxy as its DNS and no raw sockets', async () => {
    const { argv } = await recorded(startAgent);
    const joined = argv.join(' ');
    expect(joined).toContain(
      '--network argus-run-x-network --dns 10.77.0.2 --cap-drop NET_RAW',
    );
    expect(joined).not.toContain('NET_ADMIN');
    expect(joined).not.toContain('container:');
    expect(joined).toContain(
      '--mount type=bind,source=/runs/x/ca,target=/ca,readonly',
    );
  });

  // Fails if someone puts the proxy's input -- which holds the test key and
  // password -- in argv, where every process listing on the host shows it.
  it('hands the proxy its input through the environment, never argv', async () => {
    const key = 'sk_test_51HxLedgerlinePayouts00';
    const { argv, environment } = await recorded((runtime) =>
      runtime.startProxy({
        name: 'argus-run-x-proxy',
        image: 'argus/run-codex:local',
        networks: NETWORKS,
        gateway: { host: 'host.docker.internal', port: 3002 },
        proxyInput: JSON.stringify({ keySwap: { value: key } }),
        caDir: '/runs/x/ca',
      }),
    );
    expect(argv.join(' ')).not.toContain(key);
    expect(argv).toContain('ARGUS_PROXY');
    expect(environment).toContain(key);
    expect(argv.join(' ')).toContain(
      '--network argus-run-x-network --network argus-run-x-outside',
    );
    expect(argv.join(' ')).toContain('--sysctl net.ipv4.ip_forward=1');
  });
});
