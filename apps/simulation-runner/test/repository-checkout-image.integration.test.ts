import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  cloneRepository,
  createGitCommand,
} from '../src/source/repository-checkout.js';

/**
 * Fetching a repository with the git a deployed runner has: the `tools` stage
 * of the runner's own Dockerfile, the same base and the same `apt-get install
 * git`. The other checkout tests run this machine's git, which is newer than
 * Debian's, and passed while every deployed preparation failed at checkout.
 *
 * The repository is served over HTTP from this process; the container reaches
 * it as `host.docker.internal`.
 */

const PACKAGE_ROOT = join(import.meta.dirname, '..');
const REPOSITORY_ROOT = join(PACKAGE_ROOT, '..', '..', '..');
const TOOLS = 'argus-test-runner/tools:test';

/**
 * What every process here runs with: no global or system git configuration,
 * so a developer's own settings -- commit signing, hooks, a default branch --
 * never decide whether the repository this file makes can be made.
 */
const ENVIRONMENT = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

function run(
  command: string,
  argv: readonly string[],
  cwd?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...argv], {
      env: ENVIRONMENT,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(cwd === undefined ? {} : { cwd }),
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

async function succeed(
  command: string,
  argv: readonly string[],
  cwd?: string,
): Promise<string> {
  const result = await run(command, argv, cwd);
  if (result.code !== 0) {
    throw new Error(`${command} ${argv.join(' ')}: ${result.stderr}`);
  }
  return result.stdout.trim();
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
const roots: string[] = [];
const servers: Server[] = [];

beforeAll(async () => {
  if (unavailable !== undefined) return;
  await succeed('docker', [
    'build',
    '--target',
    'tools',
    '--tag',
    TOOLS,
    '--file',
    join(PACKAGE_ROOT, 'Dockerfile'),
    REPOSITORY_ROOT,
  ]);
}, 600_000);

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

afterAll(async () => {
  if (unavailable !== undefined) return;
  await run('docker', ['image', 'rm', TOOLS]);
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** One file on `main`, as a bare repository git's dumb HTTP can serve. */
async function repository(root: string): Promise<string> {
  const work = join(root, 'work');
  await succeed('git', ['init', '--quiet', '--initial-branch=main', work]);
  await writeFile(join(work, 'README'), 'hello\n');
  await succeed('git', ['-C', work, 'add', '--all']);
  await succeed('git', [
    '-C',
    work,
    '-c',
    'user.name=Argus',
    '-c',
    'user.email=argus@example.test',
    'commit',
    '--quiet',
    '--message',
    'start',
  ]);
  const bare = join(root, 'repo.git');
  await succeed('git', ['clone', '--quiet', '--bare', work, bare]);
  await succeed('git', ['-C', bare, 'update-server-info']);
  return bare;
}

/** Serves a bare repository's files, on every interface the container can reach. */
async function serve(bare: string): Promise<string> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    void readFile(join(bare, path.replace(/^\/repo\.git/, ''))).then(
      (body) => response.writeHead(200).end(body),
      () => response.writeHead(404).end(),
    );
  });
  servers.push(server);
  server.listen(0, '0.0.0.0');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return `http://host.docker.internal:${String(port)}/repo.git`;
}

/**
 * A `git` that runs inside the tools image, as this user, with the scratch
 * directory at the same path, so the runner's code is handed it unchanged.
 */
async function gitInImage(root: string): Promise<string> {
  const binary = join(root, 'git');
  await writeFile(
    binary,
    `#!/bin/sh
exec docker run --rm --user "$(id -u):$(id -g)" --env HOME=/tmp \\
  --add-host=host.docker.internal:host-gateway \\
  --volume "${root}:${root}" --workdir "$(pwd)" ${TOOLS} git "$@"
`,
  );
  await chmod(binary, 0o755);
  return binary;
}

describe('fetching a repository with the runner image git', () => {
  it('checks out the commit it was given', async () => {
    // Its real path: on macOS the temporary directory is a link, and the
    // container is handed whatever path git reports it is in.
    const root = await realpath(
      await mkdtemp(join(tmpdir(), 'argus-checkout-image-')),
    );
    roots.push(root);
    const bare = await repository(root);
    const commit = await succeed('git', ['-C', bare, 'rev-parse', 'main']);
    const url = await serve(bare);
    const into = join(root, 'clone');

    const result = await cloneRepository(
      createGitCommand(await gitInImage(root), { command: () => undefined }),
      { url, revision: commit },
      into,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: 'cloned', commit });
    expect(await readFile(join(into, 'README'), 'utf8')).toBe('hello\n');
  }, 120_000);
});
