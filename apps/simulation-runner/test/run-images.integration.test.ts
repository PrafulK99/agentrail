import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { SimulationPreparationReport } from '@agentrail/contracts';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { prepareAttempt } from '../src/claim/preparation-attempt.js';
import {
  createContainerRuntime,
  createPreparedImageBuilder,
} from '../src/container/agent-container.js';
import {
  runnerDockerCli,
  type RunnerDockerCli,
} from './support/runner-docker-cli.js';
import { prebuiltImage } from './support/prebuilt-image.js';

/**
 * What an image does before and around its agent, against the images this
 * file builds from `images/`.
 *
 * The first test in this repository at the Docker boundary, and it exists
 * because the guard it covers is the fix for the worst defect of the last
 * review round -- and that guard could be deleted from either image with
 * every gate still green.
 *
 * The rule it protects: **preparing the agent is ours, so its failure is
 * never the agent's.** A non-zero exit with no `/output/never-started` is read
 * by the runner as `agent_failed`, which is a RESULT -- the run ends there, is
 * never tried again, and the record states that an agent failed a run it never
 * executed. the run rules both forbid that.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`. The images
 * are built here, under this file's own tags, so a daemon that answers and
 * cannot build or run them is a failure, never a skip. No provider is ever
 * called: the gateway is a stand-in, and wherever an agent has to run, so is
 * the agent.
 */

/**
 * Every image and container this file makes is named under this, so it never
 * touches a developer's `argus/run-*:local` or a runner's `argus-run-*`.
 */
const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const PACKAGE_ROOT = join(import.meta.dirname, '..');

const IMAGES = [
  {
    agent: 'claude-code',
    /**
     * Built from the agent's own Dockerfile, with a stand-in where its CLI
     * goes: the `AGENT` stage is the stand-in's image, so the CLI is never
     * downloaded.
     */
    image: `${OWNED}/run-claude-code:test`,
    binary: 'claude',
    /** The refusal its gateway test is given; the four take both in turn. */
    refusedWith: 401,
    /** What the control plane sets for this image's provider. */
    theirs: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
    /** What that provider's clients expect a base URL to end in. */
    suffix: '',
    /** What it would be given if a catalogue row named the wrong provider. */
    wrong: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  },
  {
    agent: 'codex',
    image: `${OWNED}/run-codex:test`,
    binary: 'codex',
    refusedWith: 502,
    theirs: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
    suffix: '/v1',
    wrong: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
  },
  {
    agent: 'opencode',
    image: `${OWNED}/run-opencode:test`,
    binary: 'opencode',
    refusedWith: 401,
    // One image serves both providers; these are the ones the shared tests
    // hand it, and the provider test below hands it OpenAI's too.
    theirs: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
    suffix: '',
    // No provider is wrong for OpenCode: it runs every provider, and picks
    // one by which base URL it was given.
    wrong: [],
    /** What it names when it has none of them. */
    missing: [
      'ANTHROPIC_BASE_URL',
      'OPENAI_BASE_URL',
      'GOOGLE_GEMINI_BASE_URL',
      'XAI_BASE_URL',
      'DEEPSEEK_BASE_URL',
      'META_BASE_URL',
    ],
  },
  {
    agent: 'cursor',
    image: `${OWNED}/run-cursor:test`,
    binary: 'agent',
    refusedWith: 502,
    theirs: ['CURSOR_API_KEY', 'CURSOR_API_ENDPOINT'],
    suffix: '',
    wrong: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
  },
] as const;

/**
 * Stands in for either agent, so no provider is ever called: it answers the
 * version and login steps, does whatever a test left in `/input/agent-does`,
 * and otherwise finishes by itself at once.
 */
const STAND_IN_AGENT = `#!/bin/bash
case "$1" in
  --version) echo '0.0.0 (stand-in)'; exit 0 ;;
  login) cat >/dev/null; exit 0 ;;
  # OpenCode's session listing, as the image collects it: none.
  session) echo '[]'; exit 0 ;;
esac
# Open modes, so the test can remove what the stand-in wrote as another uid.
if [[ -f /input/agent-does ]]; then (umask 0000 && bash /input/agent-does); fi
# What it was launched with, so a test can read how the image started it.
jq -nc --arg args "$*" --arg config "\${OPENCODE_CONFIG_CONTENT-}" \\
  '{type: "done", args: $args, config: $config}'
exit 0
`;

/** Shaped like a run token; worth nothing anywhere. */
const TOKEN = 'sk-argus-stand-in.not-a-signature';

function run(
  command: string,
  argv: readonly string[],
  environment: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...argv], {
      env: { ...process.env, ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

/** The one probe whose failure may skip: a daemon that is not there. */
async function dockerUnavailable(): Promise<string | undefined> {
  try {
    const daemon = await run('docker', [
      'version',
      '--format',
      '{{.Server.Version}}',
    ]);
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

async function build(tag: string, context: string): Promise<void> {
  const built = await run('docker', ['build', '--tag', tag, context]);
  if (built.code !== 0) {
    throw new Error(`docker build ${tag} failed:\n${built.stderr}`);
  }
}

/**
 * A run's `ca/`, as the proxy leaves it: the public half of a CA, which every
 * image trusts before its agent starts. Made once, here, with no proxy: these
 * tests run an image alone. Made, with the Docker client, before the images:
 * when their build fails, vitest skips every later beforeAll and still runs
 * afterAll, which removes this folder and disposes of the client.
 */
let caDirectory: string;

beforeAll(async () => {
  if (unavailable !== undefined) return;
  client = await runnerDockerCli();
  caDirectory = await mkdtemp(join(tmpdir(), 'argus-run-ca-'));
  const made = await run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=argus-test-run-ca',
    '-days',
    '1',
    '-keyout',
    join(caDirectory, 'run-ca.key'),
    '-out',
    join(caDirectory, 'run-ca.pem'),
  ]);
  if (made.code !== 0) throw new Error(`openssl failed:\n${made.stderr}`);
  // Read by the image's uid, which is not this host's.
  await chmod(caDirectory, 0o755);
  await chmod(join(caDirectory, 'run-ca.pem'), 0o644);
});

beforeAll(async () => {
  if (unavailable !== undefined) return;
  await prebuiltImage('base', BASE);
  for (const { agent, image, binary } of IMAGES) {
    const standIn = `${OWNED}/stand-in-${agent}:test`;
    const context = await mkdtemp(join(tmpdir(), 'argus-stand-in-'));
    try {
      await writeFile(join(context, 'agent'), STAND_IN_AGENT);
      await writeFile(
        join(context, 'Dockerfile'),
        `FROM ${BASE}\nCOPY --chmod=0755 agent /usr/local/bin/${binary}\n`,
      );
      await build(standIn, context);
    } finally {
      await rm(context, { recursive: true, force: true });
    }
    // The agent's own Dockerfile, with the stand-in's image where its CLI
    // install would be.
    const built = await run('docker', [
      'build',
      '--build-arg',
      `BASE_IMAGE=${BASE}`,
      '--build-arg',
      `AGENT=${standIn}`,
      '--tag',
      image,
      join(PACKAGE_ROOT, 'images', agent),
    ]);
    if (built.code !== 0) {
      throw new Error(`docker build ${image} failed:\n${built.stderr}`);
    }
  }
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await client.dispose();
  await rm(caDirectory, { recursive: true, force: true });
});

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

const directories: string[] = [];
const containers: string[] = [];
afterEach(async () => {
  await Promise.all(
    containers.splice(0).map((name) => run('docker', ['rm', '--force', name])),
  );
  // An image writes into the run's home as the agent's uid -- Cursor's makes
  // `~/.cursor` there -- and on Linux this test's own user may not delete
  // inside a directory another uid made. Emptied as root in a container,
  // as the folder is that container's to own, then removed.
  await Promise.all(
    directories.splice(0).map(async (path) => {
      await run('docker', [
        'run',
        '--rm',
        '--user',
        '0:0',
        '--entrypoint',
        'find',
        '--mount',
        `type=bind,source=${path},target=/run-folder`,
        `${OWNED}/run-base:test`,
        '/run-folder',
        '-mindepth',
        '1',
        '-delete',
      ]);
      await rm(path, { recursive: true, force: true });
    }),
  );
});

async function runDirectory() {
  const root = await mkdtemp(join(tmpdir(), 'argus-image-test-'));
  directories.push(root);
  for (const part of ['input', 'workspace', 'home', 'output']) {
    await run('mkdir', ['-p', join(root, part)]);
  }
  await run('sh', ['-c', `printf hi > ${join(root, 'input', 'prompt')}`]);
  await run('sh', ['-c', `printf m > ${join(root, 'input', 'model')}`]);
  await run('chmod', ['-R', '777', root]);
  return root;
}

/** A container name this file owns, removed after each test. */
function containerName(what: string): string {
  const name = `${OWNED}-${what}-${String(process.pid)}`;
  containers.push(name);
  return name;
}

/** `docker run`, mounted and handed its environment the way the runner does. */
function runImage(
  image: string,
  root: string,
  name: string,
  environment: Record<string, string>,
) {
  return run(
    'docker',
    [
      'run',
      '--rm',
      '--name',
      name,
      // What Docker Desktop provides by itself, and Linux only on request.
      '--add-host',
      'host.docker.internal:host-gateway',
      '--mount',
      `type=bind,source=${join(root, 'input')},target=/input,readonly`,
      '--mount',
      `type=bind,source=${join(root, 'workspace')},target=/workspace`,
      '--mount',
      `type=bind,source=${join(root, 'home')},target=/home/agent`,
      '--mount',
      `type=bind,source=${join(root, 'output')},target=/output`,
      '--mount',
      `type=bind,source=${caDirectory},target=/ca,readonly`,
      ...Object.keys(environment).flatMap((variable) => ['--env', variable]),
      image,
    ],
    environment,
  );
}

/**
 * The credential gateway, as far as an image can see it: one answer to every
 * request, after an optional delay, and a list of what was asked.
 */
async function standInGateway(answer: {
  readonly status: number;
  readonly body: string;
  readonly afterMs?: number;
}) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
    setTimeout(() => {
      response.writeHead(answer.status, { 'content-type': 'text/plain' });
      response.end(answer.body);
    }, answer.afterMs ?? 0);
  });
  // Every address, because a container reaches the host through Docker's
  // bridge rather than through loopback.
  server.listen(0, '0.0.0.0');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => {
          done();
        });
      }),
  };
}

/** A port nothing listens on: taken, then given back. */
async function closedPort(): Promise<number> {
  const gateway = await standInGateway({ status: 200, body: '' });
  await gateway.close();
  return gateway.port;
}

/** The provider's variables for this image, pointed at a gateway. */
function environmentFor(
  { theirs, suffix }: (typeof IMAGES)[number],
  port: number,
): Record<string, string> {
  const [credential, baseUrl] = theirs;
  return {
    [credential]: TOKEN,
    [baseUrl]: `http://host.docker.internal:${String(port)}/r/${TOKEN}${suffix}`,
  };
}

describe('a run image whose own step fails before the agent', () => {
  for (const one of IMAGES) {
    const { agent, image, wrong } = one;
    const missing = 'missing' in one ? one.missing : one.theirs;
    it(`${agent}: says the agent was never started, rather than exiting like a failed one`, async () => {
      const root = await runDirectory();
      // The wrong provider's variables: nothing pairs an agent's image with a
      // provider, so a catalogue row naming the wrong one is a configuration
      // mistake rather than an impossible state.
      const environment = Object.fromEntries(
        wrong.map((name) => [name, 'sk-argus-a-token.and-signature']),
      );

      const result = await runImage(
        image,
        root,
        containerName(`wrong-${agent}`),
        environment,
      );

      expect(result.code).toBe(1);

      const neverStarted = await readFile(
        join(root, 'output', 'never-started'),
        'utf8',
      );
      // It names what was missing, so the failure the runner logs and
      // reports for a `could_not_start` -- the only record of why, since the
      // customer reads a fixed sentence -- says which variable.
      for (const name of missing) expect(neverStarted).toContain(name);

      // Our own narration is not the agent's. `stderr.log` is evidence of
      // what the agent wrote, and the agent never ran.
      expect(result.stderr).toBe('');
    }, 120_000);
  }
});

/**
 * The gateway is asked about this run -- its own base URL, token and all --
 * before the agent starts. A gateway that is there but refuses the token, or
 * has no key for the provider, used to pass a liveness check and leave the
 * agent to fail its first call: `agent_failed`, final.
 */
describe('a run image asking the gateway about its own run', () => {
  // `probe_gateway` in the base's entrypoint-lib.sh handles both refusals and
  // a gateway that does not answer, the same way for every image. What each
  // image's own entrypoint adds is the URL it asks. So each image is refused
  // once, the four taking the two refusals in turn, and one is left
  // unanswered.
  const refusals = {
    401: 'the run token was refused',
    502: 'no endpoint or key for this provider',
  } as const;
  for (const one of IMAGES) {
    const status = one.refusedWith;
    const body = refusals[status];
    it(`${one.agent}: never starts the agent when the gateway answers ${String(status)}`, async () => {
      const gateway = await standInGateway({ status, body });
      try {
        const root = await runDirectory();
        const result = await runImage(
          one.image,
          root,
          containerName(`refused-${one.agent}`),
          environmentFor(one, gateway.port),
        );

        expect(result.code).toBe(1);
        // This run's own URL, less any `/v1`, and nothing forwarded.
        expect(gateway.requests).toEqual([`GET /r/${TOKEN}`]);
        expect(
          await readFile(join(root, 'output', 'never-started'), 'utf8'),
        ).toBe(
          `the credential gateway answered ${String(status)}: ${body}, so the agent was never started\n`,
        );
        // The token is in the URL it asked for, and written down nowhere.
        expect(
          await readFile(join(root, 'output', 'entrypoint.log'), 'utf8'),
        ).not.toContain(TOKEN);
        expect(result.stderr).toBe('');
      } finally {
        await gateway.close();
      }
    }, 120_000);
  }

  const [unanswered] = IMAGES;
  it(`${unanswered.agent}: never starts the agent when the gateway does not answer`, async () => {
    const root = await runDirectory();
    const result = await runImage(
      unanswered.image,
      root,
      containerName(`silent-${unanswered.agent}`),
      environmentFor(unanswered, await closedPort()),
    );

    expect(result.code).toBe(1);
    expect(await readFile(join(root, 'output', 'never-started'), 'utf8')).toBe(
      'the credential gateway did not answer, so the agent was never started\n',
    );
    expect(result.stderr).toBe('');
  }, 120_000);
});

describe('a run image around its agent', () => {
  for (const one of IMAGES) {
    /**
     * A stop that lands while the entrypoint is still checking only sets a
     * flag -- there is no agent yet for its trap to end. Launching anyway
     * started an agent nobody was waiting for, and the budget's stop then
     * recorded a time limit on a run that never happened.
     */
    it(`${one.agent}: does not start the agent when a stop arrives during its checks`, async () => {
      const gateway = await standInGateway({
        status: 200,
        body: 'ok',
        afterMs: 2_000,
      });
      try {
        const root = await runDirectory();
        const name = containerName(`stopped-${one.agent}`);
        const running = runImage(
          one.image,
          root,
          name,
          environmentFor(one, gateway.port),
        );
        // The gateway has been asked and has not answered: the entrypoint is
        // still checking when the stop arrives.
        while (gateway.requests.length === 0) await delay(50);
        await run('docker', ['stop', '--time', '10', name]);
        const result = await running;

        expect(result.code).toBe(143);
        expect(
          await readFile(join(root, 'output', 'never-started'), 'utf8'),
        ).toBe('stopped before the agent started\n');
        expect(
          await readFile(join(root, 'output', 'entrypoint.log'), 'utf8'),
        ).not.toContain(`starting ${one.binary}`);
      } finally {
        await gateway.close();
      }
    }, 120_000);

    /**
     * The patch is against the commit the runner checked out, not against
     * whatever the agent left as HEAD: an agent that commits its own work
     * would otherwise record no changes at all.
     */
    it(`${one.agent}: records the agent's changes against the commit it was given`, async () => {
      const gateway = await standInGateway({ status: 200, body: 'ok' });
      try {
        const root = await runDirectory();
        const code = join(root, 'workspace');
        await writeFile(join(code, 'kept.txt'), 'one\n');
        await writeFile(join(code, 'removed.txt'), 'gone\n');
        const git = (...argv: string[]) =>
          run('git', [
            '-C',
            code,
            '-c',
            'user.name=t',
            '-c',
            'user.email=t@t',
            ...argv,
          ]);
        // Tracked although the add would skip them: they must not read as
        // deleted when the agent leaves them alone.
        await writeFile(join(code, '.gitignore'), 'build/\n');
        await run('mkdir', [
          '-p',
          join(code, 'build'),
          join(code, 'node_modules', 'kept'),
        ]);
        await writeFile(join(code, 'build', 'kept.txt'), 'built\n');
        await writeFile(join(code, 'node_modules', 'kept', 'index.js'), 'x\n');
        await git('init', '--quiet');
        // The whole directory is opened to the container's uid below, which
        // is a change of mode to every file and not the agent's doing.
        await git('config', 'core.fileMode', 'false');
        // The agent below commits in this repository as the container's
        // uid; open object directories let the cleanup remove what it writes
        // on a host where the test runs as another user.
        await git('config', 'core.sharedRepository', '0777');
        await git('add', '--all', '--force');
        await git('commit', '--quiet', '--message', 'start');
        const base = (await git('rev-parse', 'HEAD')).stdout.trim();
        await writeFile(join(root, 'input', 'base-commit'), base);
        await writeFile(
          join(root, 'input', 'agent-does'),
          [
            'printf "two\\n" >> kept.txt',
            'rm removed.txt',
            'printf "new\\n" > added.txt',
            'mkdir -p node_modules/x && printf "fetched\\n" > node_modules/x/index.js',
            'git -c user.name=a -c user.email=a@a commit --quiet --all --message agent',
          ].join('\n'),
        );
        await run('chmod', ['-R', '777', root]);

        const result = await runImage(
          one.image,
          root,
          containerName(`changes-${one.agent}`),
          environmentFor(one, gateway.port),
        );

        expect(result.code).toBe(0);
        const patch = await readFile(
          join(root, 'output', 'changes.diff'),
          'utf8',
        );
        expect(patch).toContain('diff --git a/kept.txt b/kept.txt');
        expect(patch).toContain('+two');
        expect(patch).toContain('deleted file mode');
        expect(patch).toContain('diff --git a/added.txt b/added.txt');
        expect(patch).not.toContain('node_modules');
        expect(patch).not.toContain('build/kept.txt');
      } finally {
        await gateway.close();
      }
    }, 120_000);

    it(`${one.agent}: records an empty project's changes against nothing, and leaves no repository behind`, async () => {
      const gateway = await standInGateway({ status: 200, body: 'ok' });
      try {
        const root = await runDirectory();
        await writeFile(
          join(root, 'input', 'agent-does'),
          'printf "new\\n" > added.txt',
        );
        await run('chmod', ['-R', '777', root]);

        const result = await runImage(
          one.image,
          root,
          containerName(`empty-${one.agent}`),
          environmentFor(one, gateway.port),
        );

        expect(result.code).toBe(0);
        const patch = await readFile(
          join(root, 'output', 'changes.diff'),
          'utf8',
        );
        expect(patch).toContain('new file mode');
        expect(patch).toContain('+new');
        await expect(stat(join(root, 'workspace', '.git'))).rejects.toThrow();
      } finally {
        await gateway.close();
      }
    }, 120_000);

    /**
     * The mark is what tells the runner the session was copied out. The
     * `session/` directory cannot: the image makes it before anything else.
     */
    it(`${one.agent}: marks the session collected once it has copied it out`, async () => {
      const gateway = await standInGateway({ status: 200, body: 'ok' });
      try {
        const root = await runDirectory();
        const result = await runImage(
          one.image,
          root,
          containerName(`finished-${one.agent}`),
          environmentFor(one, gateway.port),
        );

        expect(result.code).toBe(0);
        await expect(
          stat(join(root, 'output', 'session-collected')),
        ).resolves.toBeTruthy();
      } finally {
        await gateway.close();
      }
    }, 120_000);
  }
});

/**
 * A run with a browser gives its agent Playwright MCP on the browser's CDP
 * endpoint, and a run with the product's MCP servers gives it those, each in
 * its own agent's configuration (runtime LLD 7.2). The stand-in leaves what
 * it was launched with in `/output/launched/`: its argv, OpenCode's
 * configuration variable, and the file Claude Code was pointed at; Cursor's
 * file is in the run's home.
 *
 * Fails if someone drops the Playwright MCP entry when the browser is set,
 * drops the product's servers, or stops installing Playwright MCP.
 */
describe('a run image given a browser and the product’s MCP servers', () => {
  const ENDPOINT = 'http://10.77.0.3:9222';
  const PRODUCT = {
    type: 'http',
    url: 'https://mcp.ledgerline.test/mcp',
    headers: { Authorization: 'Bearer sk_test_Qm4vPLACEHOLDER0000' },
  };
  // A registry-style name, as a product's MCP card gives it. Fails if
  // someone hands Codex the dots, which it splits the key on and then
  // refuses to start.
  const PRODUCT_NAME = 'io.ledgerline/payouts';
  // A local server started with arguments, as the API splits the vault's
  // command line. Fails if someone drops `args` for an agent: no agent can
  // start `npx -y @ledgerline/mcp` as one program name.
  const LOCAL = {
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@ledgerline/mcp'],
    env: { LEDGERLINE_API_KEY: 'sk_test_Qm4vPLACEHOLDER0000' },
  };
  const PLAYWRIGHT = {
    type: 'stdio',
    command: 'playwright-mcp',
    args: ['--cdp-endpoint', ENDPOINT],
  };
  const RECORD_LAUNCH = `mkdir -p /output/launched
tr '\\0' '\\n' </proc/$PPID/cmdline >/output/launched/argv
printf '%s' "\${OPENCODE_CONFIG_CONTENT-}" >/output/launched/opencode-config
if [[ -f /tmp/argus-mcp.json ]]; then cp /tmp/argus-mcp.json /output/launched/claude-mcp.json; fi
command -v playwright-mcp >/output/launched/playwright-mcp
`;
  const launched = (root: string, file: string) =>
    readFile(join(root, 'output', 'launched', file), 'utf8');
  const seen: Record<
    (typeof IMAGES)[number]['agent'],
    { read: (root: string) => Promise<unknown>; expected: unknown }
  > = {
    'claude-code': {
      read: async (root) =>
        JSON.parse(await launched(root, 'claude-mcp.json')) as unknown,
      // Beside the permission tool the image already gives it.
      expected: {
        mcpServers: {
          argus: expect.objectContaining({ command: 'node' }) as unknown,
          playwright: PLAYWRIGHT,
          [PRODUCT_NAME]: PRODUCT,
          ledgerline_local: LOCAL,
        },
      },
    },
    codex: {
      read: async (root) =>
        (await launched(root, 'argv'))
          .split('\n')
          .filter((arg) => arg.startsWith('mcp_servers.')),
      expected: [
        'mcp_servers.playwright.command="playwright-mcp"',
        `mcp_servers.playwright.args=["--cdp-endpoint","${ENDPOINT}"]`,
        'mcp_servers.io_ledgerline_payouts.url="https://mcp.ledgerline.test/mcp"',
        'mcp_servers.io_ledgerline_payouts.http_headers={"Authorization" = "Bearer sk_test_Qm4vPLACEHOLDER0000"}',
        'mcp_servers.ledgerline_local.command="npx"',
        'mcp_servers.ledgerline_local.args=["-y","@ledgerline/mcp"]',
        'mcp_servers.ledgerline_local.env={"LEDGERLINE_API_KEY" = "sk_test_Qm4vPLACEHOLDER0000"}',
      ],
    },
    opencode: {
      read: async (root) =>
        (
          JSON.parse(await launched(root, 'opencode-config')) as {
            mcp: unknown;
          }
        ).mcp,
      expected: {
        playwright: {
          type: 'local',
          command: ['playwright-mcp', '--cdp-endpoint', ENDPOINT],
          enabled: true,
        },
        [PRODUCT_NAME]: {
          type: 'remote',
          url: PRODUCT.url,
          headers: PRODUCT.headers,
          enabled: true,
        },
        ledgerline_local: {
          type: 'local',
          command: ['npx', '-y', '@ledgerline/mcp'],
          enabled: true,
          environment: LOCAL.env,
        },
      },
    },
    cursor: {
      read: async (root) =>
        JSON.parse(
          await readFile(join(root, 'home', '.cursor', 'mcp.json'), 'utf8'),
        ) as unknown,
      expected: {
        mcpServers: {
          playwright: PLAYWRIGHT,
          [PRODUCT_NAME]: PRODUCT,
          ledgerline_local: LOCAL,
        },
      },
    },
  };

  for (const one of IMAGES) {
    it(`${one.agent}: gives the agent Playwright MCP on the browser, and the product's servers`, async () => {
      const gateway = await standInGateway({ status: 200, body: 'ok' });
      try {
        const root = await runDirectory();
        await writeFile(join(root, 'input', 'browser'), ENDPOINT);
        await writeFile(
          join(root, 'input', 'mcp.json'),
          JSON.stringify({
            mcpServers: { [PRODUCT_NAME]: PRODUCT, ledgerline_local: LOCAL },
          }),
        );
        await writeFile(join(root, 'input', 'agent-does'), RECORD_LAUNCH);

        const result = await runImage(
          one.image,
          root,
          containerName(`mcp-${one.agent}`),
          environmentFor(one, gateway.port),
        );

        expect(result.code).toBe(0);
        expect(await launched(root, 'playwright-mcp')).toBe(
          '/usr/local/bin/playwright-mcp\n',
        );
        expect(await seen[one.agent].read(root)).toEqual(
          seen[one.agent].expected,
        );
        if (one.agent === 'cursor') {
          expect(await launched(root, 'argv')).toContain('--approve-mcps');
        }
      } finally {
        await gateway.close();
      }
    }, 120_000);
  }
});

/**
 * One OpenCode image serves two providers: the control plane hands it
 * Anthropic's variables or OpenAI's, by the provider of the run's model, and
 * the image has to launch that provider and point it at the gateway. An image
 * that assumed one provider would send every run of the other to the wrong
 * address under the wrong model name.
 */
describe('the OpenCode image choosing its provider', () => {
  const opencode = IMAGES.find(({ agent }) => agent === 'opencode');
  const cases = [
    {
      provider: 'anthropic',
      variables: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
      suffix: '',
      // Its Anthropic client takes the URL with the /v1 Anthropic's own
      // clients append themselves.
      configured: '/v1',
    },
    {
      provider: 'openai',
      variables: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
      suffix: '/v1',
      configured: '',
    },
  ] as const;

  for (const one of cases) {
    it(`launches ${one.provider} when handed its variables`, async () => {
      const gateway = await standInGateway({ status: 200, body: 'ok' });
      try {
        const root = await runDirectory();
        const [credential, baseUrl] = one.variables;
        const url = `http://host.docker.internal:${String(gateway.port)}/r/${TOKEN}${one.suffix}`;

        const result = await runImage(
          opencode?.image ?? '',
          root,
          containerName(`provider-${one.provider}`),
          { [credential]: TOKEN, [baseUrl]: url },
        );

        expect(result.code).toBe(0);
        expect(gateway.requests).toEqual([`GET /r/${TOKEN}`]);
        // OpenCode runs as a server whose stdout is a banner, so the image
        // keeps it with its own notes; the stand-in's line is there. The
        // model goes to the server with each message, not on its command
        // line, so the provider shows in the model the image starts with.
        const notes = await readFile(
          join(root, 'output', 'entrypoint.log'),
          'utf8',
        );
        expect(notes).toContain(
          `starting opencode with model ${one.provider}/m`,
        );
        const launched = JSON.parse(
          notes.split('\n').find((line) => line.startsWith('{')) ?? '',
        ) as { config: string };
        const config = JSON.parse(launched.config) as {
          provider: Record<string, { options: { baseURL: string } }>;
        };
        expect(Object.keys(config.provider)).toEqual([one.provider]);
        expect(config.provider[one.provider]?.options.baseURL).toBe(
          `${url}${one.configured}`,
        );
      } finally {
        await gateway.close();
      }
    }, 120_000);
  }
});

/**
 * The machine every agent works in. The agent is not root and its home is the
 * run's own empty folder, mounted over whatever the image put there -- so a
 * toolchain installed under root's home, or a package manager pointed at a
 * directory this user cannot write, works in a build and fails in every run.
 * Everything here runs offline: nothing is fetched.
 *
 * The empty home here is in memory and goes with the container. A folder on
 * the host would be left holding what Go and Cargo write as the agent's uid,
 * which the test's own user cannot remove on Linux.
 */
describe('the base image, as the agent uses it', () => {
  it('builds and installs with every toolchain, and has sudo', async () => {
    const script = [
      'set -e',
      // A global install lands in the agent's home and on its PATH.
      'mkdir /tmp/tool && cd /tmp/tool',
      `printf '{"name":"tool","version":"1.0.0","bin":{"tool":"tool.js"}}' > package.json`,
      `printf '#!/usr/bin/env node\\nconsole.log("node ok")\\n' > tool.js`,
      'npm install --global --silent /tmp/tool',
      'tool',
      'python3 -m venv /tmp/venv && /tmp/venv/bin/python -c "print(\'python ok\')"',
      // `python` too, as a developer machine has it: agents call it by name.
      'python -c "print(\'python by name ok\')"',
      'ruby -e \'puts "ruby ok"\'',
      'mkdir /tmp/go && cd /tmp/go && go mod init example.com/go >/dev/null 2>&1',
      `printf 'package main\\nimport "fmt"\\nfunc main() { fmt.Println("go ok") }\\n' > main.go`,
      'go run .',
      'cd /tmp && cargo new --quiet --offline rust && cd rust && cargo run --quiet --offline',
      'sudo -n true && echo "sudo ok"',
    ].join('\n');

    const result = await run('docker', [
      'run',
      '--rm',
      '--name',
      containerName('toolchains'),
      '--user',
      '10001:10001',
      '--tmpfs',
      '/home/agent:exec,uid=10001,gid=10001,size=1g',
      `${OWNED}/run-base:test`,
      'bash',
      '-c',
      script,
    ]);

    expect(result.stderr).toBe('');
    expect(result.stdout.split('\n').filter(Boolean)).toEqual([
      'node ok',
      'python ok',
      'python by name ok',
      'ruby ok',
      'go ok',
      'Hello, world!',
      'sudo ok',
    ]);
    expect(result.code).toBe(0);
  }, 300_000);
});

/**
 * What Deploy and Refresh agent images record: each line `build.sh --push`
 * prints names an agent, its repository, and the digest the registry serves
 * for it. The catalogue pins runs to that digest, so a line naming the wrong
 * repository, or a digest the registry does not have, fails only at the next
 * deploy -- or worse, records an image no run can pull.
 */
describe('building with --push', () => {
  it('prints each agent with the digest its registry serves', async () => {
    // Two directories, named with --only: the do-nothing agent, which
    // installs nothing, and the browser, which is prebuilt. Every agent would
    // download each CLI only to push it here.
    const PUSHED = ['do-nothing', 'browser'];
    const registry = containerName('registry');
    // A port chosen here rather than by Docker: Docker Desktop publishes a
    // port it picks under one number on the host and another inside its VM,
    // where the daemon that pushes runs.
    const address = `127.0.0.1:${String(await closedPort())}`;
    const started = await run('docker', [
      'run',
      '--detach',
      '--name',
      registry,
      '--publish',
      `${address}:5000`,
      'registry:2',
    ]);
    expect(started.code).toBe(0);
    // Until it listens: curl's exit code says so, where fetch would throw.
    while (
      (await run('curl', ['--silent', '--fail', `http://${address}/v2/`]))
        .code !== 0
    ) {
      await delay(100);
    }
    const prefix = `${address}/${OWNED}`;

    try {
      const pushed = await run(join(PACKAGE_ROOT, 'images/build.sh'), [
        '--push',
        '--only',
        PUSHED.join(','),
        prefix,
        'pushed',
      ]);
      expect(pushed.code, pushed.stderr.slice(-2_000)).toBe(0);

      const lines = pushed.stdout
        .trim()
        .split('\n')
        .map((line) => line.split(' '));
      // One line per directory it was asked for, in whatever order the script
      // walks them, and no other: the base is pushed but not printed, and the
      // discovery image is never pushed here. Fails if someone stops printing
      // the browser, whose digest the deploy hands the runner.
      expect(
        lines.map(([agent, repository]) => [agent, repository]).sort(),
      ).toEqual(PUSHED.map((name) => [name, `${prefix}/run-${name}`]).sort());
      for (const [agent, , digest] of lines) {
        const served = await fetch(
          `http://${address}/v2/${OWNED}/run-${agent ?? ''}/manifests/pushed`,
          {
            method: 'HEAD',
            headers: {
              accept: [
                'application/vnd.oci.image.index.v1+json',
                'application/vnd.oci.image.manifest.v1+json',
                'application/vnd.docker.distribution.manifest.list.v2+json',
                'application/vnd.docker.distribution.manifest.v2+json',
              ].join(', '),
            },
          },
        );
        expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(digest).toBe(served.headers.get('docker-content-digest'));
      }
    } finally {
      // The pushed tags live in the local store as well as the registry.
      await run('docker', [
        'rmi',
        `${prefix}/run-base:pushed`,
        ...PUSHED.map((name) => `${prefix}/run-${name}:pushed`),
      ]);
    }
  }, 600_000);
});

/**
 * A prepared repository image, built the way a runner builds one and copied
 * into a run's folders the way a run starts from one. The run's container
 * mounts those folders over `/workspace` and `/home/agent`, so whatever the
 * copy leaves there is all the agent has.
 */
describe('a prepared repository image', () => {
  const quiet = { command: () => undefined, problem: () => undefined };
  let builder: ReturnType<typeof createPreparedImageBuilder>;
  let runtime: ReturnType<typeof createContainerRuntime>;
  beforeAll(() => {
    if (unavailable !== undefined) return;
    builder = createPreparedImageBuilder(client.binary, quiet);
    runtime = createContainerRuntime(
      client.binary,
      quiet,
      'test-runner@http://127.0.0.1:3001',
    );
  });
  const base = `${OWNED}/run-base:test`;
  const never = new AbortController().signal;

  /** A build context holding a one-commit repository in `repository/`. */
  async function context(): Promise<{ contextDir: string; codeDir: string }> {
    const contextDir = await mkdtemp(join(tmpdir(), 'argus-prepared-'));
    directories.push(contextDir);
    const codeDir = join(contextDir, 'repository');
    await mkdir(codeDir);
    await writeFile(join(codeDir, 'README'), 'hello\n');
    const git = (...argv: string[]) =>
      run('git', [
        '-C',
        codeDir,
        '-c',
        'user.name=a',
        '-c',
        'user.email=a@a',
        ...argv,
      ]);
    await git('init', '--quiet');
    await git('add', '--all');
    await git('commit', '--quiet', '--message', 'start');
    return { contextDir, codeDir };
  }

  it("gives the run the agent's own code and home, setup included", async () => {
    const tag = `${OWNED}/prepared:copy`;
    const { contextDir, codeDir } = await context();
    const built = await builder.build(
      {
        baseImage: base,
        contextDir,
        codeDir,
        // Writes where a real setup command writes: beside the code, and into
        // the agent's home.
        setupCommand: 'mkdir node_modules && touch ~/.installed-by-setup',
        commit: 'a'.repeat(40),
        tag,
      },
      never,
    );
    expect(built).toEqual({ kind: 'built' });

    try {
      const root = await runDirectory();
      const copied = await runtime.copyPreparedCode({
        preparedImage: tag,
        workspaceDir: join(root, 'workspace'),
        homeDir: join(root, 'home'),
      });
      expect(copied).toEqual({ kind: 'copied' });

      // As the run's container sees the folders, and as its agent.
      const seen = await run('docker', [
        'run',
        '--rm',
        '--user',
        '10001:10001',
        '--mount',
        `type=bind,source=${join(root, 'workspace')},target=/workspace`,
        '--mount',
        `type=bind,source=${join(root, 'home')},target=/home/agent`,
        '--entrypoint',
        'bash',
        base,
        '-c',
        [
          'stat -c "%u %n" /workspace/README /workspace/.git /workspace/node_modules /home/agent/.installed-by-setup',
          'echo changed >> /workspace/README && echo wrote code',
          'touch /home/agent/.installed-by-setup && echo wrote home',
          'git -C /workspace log --format=%s',
        ].join(' && '),
      ]);

      expect(seen.stderr).toBe('');
      expect(seen.stdout.trim().split('\n')).toEqual([
        '10001 /workspace/README',
        '10001 /workspace/.git',
        '10001 /workspace/node_modules',
        '10001 /home/agent/.installed-by-setup',
        'wrote code',
        'wrote home',
        'start',
      ]);
    } finally {
      await run('docker', ['rmi', tag]);
    }
  }, 300_000);

  it("reports a failed setup command as failed, keeping its words in the runner's log", async () => {
    const reports: SimulationPreparationReport[] = [];
    const events: Array<Record<string, unknown>> = [];
    const preparationId = '0193f8c2-0000-4000-8000-0000000000aa';
    const { contextDir } = await context();

    const attempt = prepareAttempt(
      {
        runnerId: 'runner-a/boot-1',
        control: {
          claim: () => Promise.reject(new Error('not claimed here')),
          heartbeat: () => Promise.reject(new Error('no run')),
          report: () => Promise.reject(new Error('no run')),
          preparationHeartbeat: () =>
            Promise.reject(new Error('no heartbeat is due')),
          preparationResolved: () => Promise.resolve({ kind: 'build' }),
          probeHeartbeat: () => Promise.reject(new Error('no probe')),
          probeReport: () => Promise.reject(new Error('no probe')),
          inspectionHeartbeat: () => Promise.reject(new Error('no inspection')),
          inspectionReport: () => Promise.reject(new Error('no inspection')),
          inspectionPersona: () => Promise.reject(new Error('no inspection')),
          preparationReport: (report) => {
            reports.push(report);
            return Promise.resolve({ kind: 'recorded' });
          },
        },
        steps: {
          runRoot: contextDir,
          resolveRevision: () =>
            Promise.resolve({ kind: 'resolved', commit: 'b'.repeat(40) }),
          // The clone is git's part, proven against git elsewhere.
          cloneRepository: async (_request, into) => {
            await mkdir(into);
            await writeFile(join(into, 'README'), 'hello\n');
            return { kind: 'cloned', commit: 'b'.repeat(40) };
          },
          pullBaseImage: (image) => runtime.ensureImage(image),
          buildImage: (request, signal) => builder.build(request, signal),
        },
        baseImage: base,
        imageRepository: `${OWNED}/prepared`,
        push: () => Promise.reject(new Error('a failed build is never pushed')),
        observe: {
          event: (event) => {
            events.push(event);
          },
          problem: (problem, error) => {
            events.push({ ...problem, error });
          },
          retrying: () => undefined,
        },
        reportBackoffMs: 0,
        wait: () => Promise.resolve(),
      },
      {
        preparationId,
        url: 'https://example.test/acme/api',
        ref: 'main',
        setupCommand: 'echo "the lockfile is out of date" && exit 3',
        leaseExpiresAt: '2036-01-01T00:00:00.000Z',
      },
    );
    await attempt.finished;

    // The control plane hears only that it failed; the command's own words
    // are reported from this host.
    expect(reports).toEqual([
      { runnerId: 'runner-a/boot-1', preparationId, outcome: 'failed' },
    ]);
    expect(
      String(
        (
          events.find((event) => event.message === 'the preparation failed')
            ?.error as Error | undefined
        )?.message,
      ),
    ).toContain('the lockfile is out of date');
  }, 300_000);
});
