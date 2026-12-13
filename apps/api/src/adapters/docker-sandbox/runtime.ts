import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export type DockerCommand = (
  args: readonly string[],
  environment?: Readonly<Record<string, string>>,
) => Promise<string>;

export const runDocker: DockerCommand = async (args, environment) => {
  const result = await exec('docker', [...args], {
    timeout: 90_000,
    env: { ...process.env, ...environment },
  });
  return result.stdout;
};

/** Writes input to Docker's stdin without putting it in a command line or host bind mount. */
export function writeDockerInput(
  args: readonly string[],
  input: string | Buffer,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [...args],
      { timeout: 90_000 },
      (error) => {
        if (error)
          reject(
            new DockerSandboxInputError(
              'Docker could not write sandbox input',
              { cause: error },
            ),
          );
        else resolve();
      },
    );
    child.stdin?.once('error', reject);
    child.stdin?.end(input);
  });
}

class DockerSandboxInputError extends Error {
  override readonly name = 'DockerSandboxInputError';
}

class DockerSandboxOutputError extends Error {
  override readonly name = 'DockerSandboxOutputError';
}

export function parseDockerContainerId(output: string): string {
  const id = output.trim();
  if (!/^[0-9a-f]{64}$/u.test(id))
    throw new DockerSandboxOutputError(
      'Docker returned an invalid container ID',
    );
  return id;
}

export const SANDBOX_INTERNAL_NETWORK = 'agentrail-sandbox-internal';
export const DEFAULT_SANDBOX_USER = '1000:1000';

export async function ensureInternalSandboxNetwork(
  command: DockerCommand,
  networkName = SANDBOX_INTERNAL_NETWORK,
): Promise<{ network: string; gatewayIp: string }> {
  const inspect = () =>
    command([
      'network',
      'inspect',
      '--format',
      '{{.Internal}} {{(index .IPAM.Config 0).Gateway}}',
      networkName,
    ]);
  let output: string;
  try {
    output = await inspect();
  } catch (error: unknown) {
    const stderr =
      error instanceof Error &&
      'stderr' in error &&
      typeof error.stderr === 'string'
        ? error.stderr
        : '';
    if (!/No such network|not found/iu.test(stderr)) throw error;
    await command([
      'network',
      'create',
      '--internal',
      '--driver',
      'bridge',
      networkName,
    ]);
    output = await inspect();
  }
  const [internal, gatewayIp] = output.trim().split(/\s+/u);
  if (internal !== 'true' || !gatewayIp) {
    throw new DockerSandboxOutputError(
      `Docker network ${networkName} must be an internal bridge network`,
    );
  }
  return { network: networkName, gatewayIp };
}

export function createDockerSandboxRuntime(
  command: DockerCommand,
  reportFailure: (error: unknown) => void,
) {
  const running = new Map<
    string,
    Promise<{ id: string; timer: NodeJS.Timeout }>
  >();
  const stopContainer = async (id: string) => {
    try {
      await command(['rm', '-f', id]);
    } catch (error: unknown) {
      if (
        !(error instanceof Error) ||
        !('stderr' in error) ||
        typeof error.stderr !== 'string' ||
        !/No such container:|removal of container [a-f0-9]+ is already in progress/iu.test(
          error.stderr,
        )
      )
        throw error;
    }
  };

  async function stop(name: string): Promise<void> {
    const start = running.get(name);
    if (!start) {
      await stopContainer(name);
      return;
    }
    const { id, timer } = await start;
    clearTimeout(timer);
    try {
      await stopContainer(id);
    } finally {
      running.delete(name);
    }
  }

  return {
    async start(input: {
      name: string;
      image: string;
      cpu: number;
      timeoutMs: number;
      user?: string;
      network?: string;
      options?: readonly string[];
      environment?: Readonly<Record<string, string>>;
      arguments: readonly string[];
    }): Promise<void> {
      const existing = running.get(input.name);
      if (existing) {
        await existing;
        return;
      }
      const start = async () => {
        try {
          const id = parseDockerContainerId(
            await command(
              [
                'run',
                '--detach',
                '--rm',
                '--name',
                input.name,
                '--read-only',
                '--user',
                input.user ?? DEFAULT_SANDBOX_USER,
                '--cap-drop=ALL',
                '--security-opt=no-new-privileges',
                '--pids-limit=512',
                `--memory=${String(input.cpu * 2048)}m`,
                `--cpus=${String(input.cpu)}`,
                '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777',
                '--tmpfs=/run/argus:rw,nosuid,nodev,uid=1000,gid=1000,mode=0700',
                ...(input.network ? ['--network', input.network] : []),
                ...(input.options ?? []),
                ...Object.keys(input.environment ?? {}).flatMap((key) => [
                  '--env',
                  key,
                ]),
                '--entrypoint',
                'timeout',
                input.image,
                '--signal=TERM',
                '--kill-after=5s',
                `${String(input.timeoutMs / 1000)}s`,
                ...input.arguments,
              ],
              input.environment,
            ),
          );
          const timer = setTimeout(() => {
            void stop(input.name).catch(reportFailure);
          }, input.timeoutMs).unref();
          return { id, timer };
        } catch (error: unknown) {
          try {
            await stopContainer(input.name);
          } catch (cleanupError: unknown) {
            reportFailure(cleanupError);
          }
          throw error;
        }
      };
      const launch = start();
      running.set(input.name, launch);
      try {
        await launch;
      } catch (error: unknown) {
        running.delete(input.name);
        throw error;
      }
    },
    stop,
    async close(): Promise<void> {
      const outcomes = await Promise.allSettled([...running.keys()].map(stop));
      for (const outcome of outcomes)
        if (outcome.status === 'rejected') reportFailure(outcome.reason);
    },
  };
}
