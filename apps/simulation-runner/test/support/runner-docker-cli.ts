import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The `docker` client a deployed runner drives the machine's Docker with: the
 * `docker-cli` stage of the runner's own Dockerfile, copied out of it. The
 * suites that drive the container runtime ran this machine's client, which is
 * newer, and passed while every deployed stop failed on a flag the shipped
 * client does not have.
 *
 * Only on Linux: the shipped client is a Linux program, and a Mac cannot run
 * it. There the machine's own `docker` stands in, and CI, which is Linux,
 * runs the shipped one.
 */
export interface RunnerDockerCli {
  /** What to hand `createContainerRuntime` and `createPreparedImageBuilder`. */
  readonly binary: string;
  /** Removes the copied client and the image it came from. */
  dispose(): Promise<void>;
}

const PACKAGE_ROOT = join(import.meta.dirname, '..', '..');
const REPOSITORY_ROOT = join(PACKAGE_ROOT, '..', '..', '..');

async function docker(argv: readonly string[]): Promise<void> {
  const failure = await new Promise<string | undefined>((resolve, reject) => {
    const child = spawn('docker', [...argv], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) =>
      resolve(code === 0 ? undefined : stderr.trim()),
    );
  });
  if (failure !== undefined) {
    throw new Error(`docker ${argv.join(' ')}: ${failure}`);
  }
}

export async function runnerDockerCli(): Promise<RunnerDockerCli> {
  const binaryOverride =
    process.env.AGENTRAIL_RUNNER_DOCKER_CLI ??
    process.env.ARGUS_RUNNER_DOCKER_CLI;
  if (binaryOverride) {
    return { binary: binaryOverride, dispose: () => Promise.resolve() };
  }
  if (process.platform !== 'linux') {
    return { binary: 'docker', dispose: () => Promise.resolve() };
  }
  // Named per call: suites run side by side outside CI, and one removing a
  // shared tag would pull the image out from under another.
  const id = randomUUID();
  const tag = `argus-test-runner/docker-cli:${id}`;
  const container = `argus-test-runner-docker-cli-${id}`;
  // Nothing to remove yet if the build fails; from here on, the image and
  // the directory are removed however the rest ends.
  await docker([
    'build',
    '--target',
    'docker-cli',
    '--tag',
    tag,
    '--file',
    join(PACKAGE_ROOT, 'Dockerfile'),
    REPOSITORY_ROOT,
  ]);
  const root = await mkdtemp(join(tmpdir(), 'argus-docker-cli-'));
  const binary = join(root, 'docker');
  const dispose = async (): Promise<void> => {
    try {
      await docker(['image', 'rm', tag]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  let copied = false;
  try {
    await docker(['create', '--name', container, tag]);
    try {
      await docker(['cp', `${container}:/usr/local/bin/docker`, binary]);
    } finally {
      await docker(['rm', container]);
    }
    copied = true;
  } finally {
    if (!copied) await dispose();
  }
  return { binary, dispose };
}
