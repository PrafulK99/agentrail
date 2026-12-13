import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

import type {
  SimulationProbeAssignment,
  SimulationProbeOutput,
} from '@agentrail/contracts';

import type { ContainerRuntime } from '../container/agent-container.js';

/**
 * One install probe's sequence (runtime LLD 11), and nothing else: a proxy
 * with no gateway on a run network of its own, the do-nothing image started
 * beside it with `argus-probe` as its entrypoint, its lines read back, and
 * everything removed. No Docker command appears here; `agent-container.ts`
 * holds them.
 *
 * `argus-probe` prints one JSON line per `--help` it read, or one
 * `{ "failed": … }` line with the installer's own words and exits 3. The
 * probe's network traffic is not stored: what the Brand Vault cites is the
 * help text.
 */

/** `argus-probe`'s exit when the install command failed. */
export const PROBE_INSTALL_FAILED = 3;

/**
 * The cause reported when the probe could not run on this host at all. The
 * Brand Vault reads it; what Docker said is logged and reported from here.
 */
export const PROBE_COULD_NOT_RUN = 'The probe could not run on its runner.';

/**
 * The whole probe's budget, from claimed to read: pulling the image, the
 * install and every `--help` (the user, 2026-11-05). A probe past it is
 * stopped and ends failed with `PROBE_TIME_LIMIT_REACHED`.
 */
export const PROBE_TIME_LIMIT_MS = 5 * 60_000;

/** The cause the Brand Vault reads for a probe stopped at its time limit. */
export const PROBE_TIME_LIMIT_REACHED =
  'The probe did not finish within 5 minutes, so it was stopped.';

export type ProbeResult =
  | {
      readonly kind: 'probed';
      readonly outputs: readonly SimulationProbeOutput[];
    }
  | { readonly kind: 'failed'; readonly cause: string }
  /** Ours, not the CLI's: reported as `PROBE_COULD_NOT_RUN`, logged in full. */
  | { readonly kind: 'could-not-run'; readonly failure: ProbeRunError }
  | { readonly kind: 'abandoned' };

/** The probe could not be run on this host: Docker's or argus-probe's words. */
export class ProbeRunError extends Error {
  override readonly name = 'ProbeRunError';
}

export interface ProbeDependencies {
  readonly container: ContainerRuntime;
  readonly runRoot: string;
  readonly stopGraceSeconds: number;
}

type ProbeLine = SimulationProbeOutput | { readonly failed: string };

export async function runProbe(
  deps: ProbeDependencies,
  probe: SimulationProbeAssignment,
  abandoned: AbortSignal,
): Promise<ProbeResult> {
  const name = `argus-probe-${probe.probeId}`;
  const root = join(deps.runRoot, `probe-${probe.probeId}`);
  const caDir = join(root, 'ca');
  const containers: string[] = [];
  // Handled the moment it is made: a proxy stream that fails while the probe
  // runs fails this probe, never the process, where an unhandled rejection
  // would end every attempt the runner holds. Awaited in `finally`.
  let proxyDrained: Promise<unknown> = Promise.resolve();
  let proxyFailure: Error | undefined;
  const networks: string[] = [];
  const couldNotRun = (words: string): ProbeResult => ({
    kind: 'could-not-run',
    failure: new ProbeRunError(words),
  });
  const overTime = new AbortController();
  const timer = setTimeout(() => {
    overTime.abort();
  }, PROBE_TIME_LIMIT_MS);
  // Either one stops the probe; which one decides what is reported.
  const stopping = AbortSignal.any([abandoned, overTime.signal]);
  const cutShort = (): ProbeResult =>
    isAborted(abandoned)
      ? { kind: 'abandoned' }
      : { kind: 'failed', cause: PROBE_TIME_LIMIT_REACHED };

  try {
    await mkdir(deps.runRoot, { recursive: true, mode: 0o700 });
    // Open, as a run's ca/ is: the proxy writes it as root.
    await mkdir(caDir, { recursive: true, mode: 0o777 });

    // A pull cannot be cancelled, so the probe stops waiting on it instead.
    const image = await untilStopped(
      deps.container.ensureImage(probe.image),
      stopping,
    );
    if (image === STOPPED) return cutShort();
    if (image.kind === 'unavailable') {
      return couldNotRun(
        `the probe image is unavailable: ${image.dockerError}`,
      );
    }
    // Lost, stopping or out of time as the pull ended: nothing more is started.
    if (isAborted(stopping)) return cutShort();
    const created = await deps.container.createRunNetworks({
      run: `${name}-network`,
      outside: `${name}-outside`,
    });
    if (created.kind === 'failed') {
      return couldNotRun(
        `creating the probe's networks failed: ${created.dockerError}`,
      );
    }
    networks.push(created.networks.run.name, created.networks.outside.name);

    const proxyName = `${name}-proxy`;
    const proxy = deps.container.startProxy({
      name: proxyName,
      image: probe.image,
      networks: created.networks,
      // No gateway: a probe calls no model. No key and no seeds either.
      gateway: undefined,
      proxyInput: '{}',
      caDir,
    });
    containers.push(proxyName);
    proxyDrained = Promise.all([
      pipeline(proxy.events, discard()),
      pipeline(proxy.errors, proxy.errorTail, discard()),
    ]).catch((error: unknown) => {
      // A stream fails with an Error; anything else is not ours to name.
      if (!(error instanceof Error)) throw error;
      proxyFailure = error;
    });
    const listening = await untilStopped(
      Promise.race([
        proxy.firstOutput.then(() => true),
        proxy.finished.then(() => false),
      ]),
      stopping,
    );
    // The proxy is stopped and removed in `finally`.
    if (listening === STOPPED) return cutShort();
    if (!listening) {
      return couldNotRun(
        `the probe's network proxy ended before it listened: ${proxy.recentErrors()}`,
      );
    }
    const address = await deps.container.addressOn(
      proxyName,
      created.networks.run.name,
    );
    if (address.kind === 'failed') {
      return couldNotRun(
        `reading the probe's proxy address failed: ${address.dockerError}`,
      );
    }

    if (isAborted(stopping)) return cutShort();
    const started = deps.container.startProbe({
      name,
      image: probe.image,
      network: created.networks.run.name,
      dns: address.address,
      caDir,
      cli: probe.cli,
      installCommand: probe.installCommand,
    });
    containers.push(name);
    const stopProbe = () => {
      void deps.container.stop(name, deps.stopGraceSeconds);
    };
    stopping.addEventListener('abort', stopProbe, { once: true });
    // A listener added to a signal that has already aborted never fires.
    if (isAborted(stopping)) stopProbe();
    const raw: string[] = [];
    const read = (async () => {
      for await (const line of jsonLines(started.events)) {
        if (line !== '') raw.push(line);
      }
    })();
    // An output that cannot be read fails the probe, which is still reported:
    // the probe is stopped so it ends, and the reason is kept.
    let outputFailure: Error | undefined;
    await Promise.all([
      Promise.all([
        read,
        pipeline(started.errors, started.errorTail, discard()),
      ]).catch((error: unknown) => {
        // A stream fails with an Error; anything else is not ours to name.
        if (!(error instanceof Error)) throw error;
        outputFailure = error;
        stopProbe();
      }),
      started.finished,
    ]);
    stopping.removeEventListener('abort', stopProbe);
    // Read only once the probe ended by itself: a stopped one can leave a
    // line cut off.
    if (isAborted(stopping)) return cutShort();
    if (outputFailure !== undefined) {
      return couldNotRun(
        `reading the probe's output failed: ${outputFailure.message}`,
      );
    }
    const lines = raw.map((line) => JSON.parse(line) as ProbeLine);

    const exit = await deps.container.readExit(name);
    if (exit.kind !== 'exited') {
      return couldNotRun(
        `the probe container did not exit cleanly: ${exit.kind === 'still-running' ? 'still running' : exit.dockerError}`,
      );
    }
    const failed = lines.find((line) => 'failed' in line);
    if (exit.exitCode === PROBE_INSTALL_FAILED && failed !== undefined) {
      return { kind: 'failed', cause: failed.failed };
    }
    const outputs = lines.filter((line) => 'helpText' in line);
    if (exit.exitCode !== 0 || outputs.length === 0) {
      return couldNotRun(
        `argus-probe exited ${String(exit.exitCode)}: ${started.recentErrors()}`,
      );
    }
    if (proxyFailure !== undefined) {
      return couldNotRun(
        `reading the probe's network proxy failed: ${proxyFailure.message}`,
      );
    }
    return { kind: 'probed', outputs };
  } finally {
    clearTimeout(timer);
    await Promise.all(
      containers.map(async (container) => {
        await deps.container.stop(container, deps.stopGraceSeconds);
        await deps.container.remove(container);
      }),
    );
    await proxyDrained;
    await deps.container.removeNetworks(networks);
    await rm(root, { recursive: true, force: true });
  }
}

const STOPPED = Symbol('stopped');

/** `work`'s answer, or `STOPPED` as soon as `signal` aborts, whichever is first. */
async function untilStopped<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  if (isAborted(signal)) return STOPPED;
  let onAbort = (): void => undefined;
  const stopped = new Promise<typeof STOPPED>((resolve) => {
    onAbort = () => {
      resolve(STOPPED);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Read through a call: the signal can abort between any two awaits, which a
 * property read narrowed by an earlier check would not show.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function discard(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}
