import { spawn } from 'node:child_process';

import type {
  ContainerRuntime,
  RunNetworks,
} from '../../src/container/agent-container.js';

/**
 * A run's two networks with subnets a suite names itself, made as
 * `createRunNetworks` makes them: the run network a bridge with no address on
 * the host, the outside network an ordinary bridge. For the tests that need
 * what Docker allows only on a network with a configured subnet -- a
 * container given its own address -- or that drive the runtime's pieces
 * without its sequence. Every run through the sequence uses the runtime's
 * own networks, from Docker's pools.
 *
 * `base` is the suite's own `10.<base>.0.0/16`, so suites running side by
 * side never ask Docker for overlapping pools; each call takes the next two
 * `/24`s in it.
 */
export function testNetworks(base: number): {
  create: (names: {
    readonly run: string;
    readonly outside: string;
  }) => Promise<RunNetworks>;
  remove: (names: readonly string[]) => Promise<void>;
} {
  let next = 0;
  return {
    async create(names) {
      const at = next;
      next += 2;
      const run = { subnet: `10.${String(base)}.${String(at)}.0/24` };
      const outside = { subnet: `10.${String(base)}.${String(at + 1)}.0/24` };
      const runGateway = `10.${String(base)}.${String(at)}.1`;
      const outsideGateway = `10.${String(base)}.${String(at + 1)}.1`;
      await docker([
        'network',
        'create',
        '-o',
        'com.docker.network.bridge.inhibit_ipv4=true',
        '--subnet',
        run.subnet,
        '--gateway',
        runGateway,
        names.run,
      ]);
      await docker([
        'network',
        'create',
        '--subnet',
        outside.subnet,
        '--gateway',
        outsideGateway,
        names.outside,
      ]);
      return {
        run: { name: names.run, subnet: run.subnet, gateway: runGateway },
        outside: {
          name: names.outside,
          subnet: outside.subnet,
          gateway: outsideGateway,
        },
      };
    },
    async remove(names) {
      for (const name of names) {
        await docker(['network', 'rm', '--force', name]);
      }
    },
  };
}

/**
 * The runtime with every container and network name it is handed renamed by
 * `owned`, so a suite only ever touches what it made.
 */
export function ownedRuntime(
  runtime: ContainerRuntime,
  owned: (name: string) => string,
): ContainerRuntime {
  return {
    ...runtime,
    createRunNetworks: (names) =>
      runtime.createRunNetworks({
        run: owned(names.run),
        outside: owned(names.outside),
      }),
    startProxy: (request) =>
      runtime.startProxy({ ...request, name: owned(request.name) }),
    startBrowser: (request) =>
      runtime.startBrowser({ ...request, name: owned(request.name) }),
    addressOn: (name, network) => runtime.addressOn(owned(name), network),
    execInProxy: (request) =>
      runtime.execInProxy({ ...request, name: owned(request.name) }),
    start: (request) =>
      runtime.start({ ...request, name: owned(request.name) }),
    stop: (name, graceSeconds) => runtime.stop(owned(name), graceSeconds),
    readExit: (name) => runtime.readExit(owned(name)),
    remove: (name) => runtime.remove(owned(name)),
  };
}

function docker(argv: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', [...argv], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker ${argv.join(' ')}: ${stderr.trim()}`));
    });
  });
}
