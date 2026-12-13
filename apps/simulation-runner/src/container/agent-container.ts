import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable, type Writable } from 'node:stream';

import {
  SIMULATION_PROJECT_FOLDER,
  type SimulationGatewayAddress,
} from '@agentrail/contracts';

import {
  PROXY_RULES_PATH,
  SEEN_SECRETS_PATH,
  type RunWorkspace,
} from '../execution/run-workspace.js';
import {
  HISTORY_REWRITTEN,
  PAST_THE_BOUNDS,
  UNAVAILABLE_FILTER,
  UNUSABLE_CHECKOUT,
} from '../setup/collect-commits.js';

/**
 * The only file in this application that knows Docker exists.
 *
 * It drives the `docker` command rather than the daemon's HTTP API, because
 * every fact this design rests on was measured through that command -- that a
 * 2 MB single line survives whole, that a stopped run keeps its events, that a
 * failing run puts its entire diagnosis in 87 bytes of stderr -- and because
 * when a run misbehaves the exact command is in the log and can be pasted into
 * a terminal.
 *
 * Nothing here decides anything. It reports what Docker said; `run-outcome.ts`
 * decides what it meant.
 */
/**
 * The label every run container and run network carries, its value the
 * runner that made it ({@link runnerOwner}). The startup sweep removes only
 * what carries its own runner's value: two runners can share one Docker, and a
 * name alone (`argus-run-*`) cannot say which of them a container is.
 */
const OWNER_LABEL = 'argus.runner';
const SCOPE_LABEL = 'argus.worker-scope';

/**
 * Which runner a container belongs to: its configured id and the control
 * plane it works for. The same on every start of one runner, so a restarted
 * runner sweeps what its killed predecessor left; different for a second
 * runner on the same host -- another local stack, which has its own control
 * plane, or a second runner given its own id.
 */
export function runnerOwner(config: {
  readonly AGENTRAIL_RUNNER_ID: string;
  readonly AGENTRAIL_CONTROL_URL: string;
}): string {
  return `${config.AGENTRAIL_RUNNER_ID}@${config.AGENTRAIL_CONTROL_URL}`;
}

interface ContainerRequest {
  readonly name: string;
  readonly image: string;
  readonly workspace: RunWorkspace;
  /**
   * Set verbatim inside the container. The runner does not know or care what
   * these are called: whichever component resolved the image also resolved the
   * names its agent expects, and this application holds no agent vocabulary.
   */
  readonly environment: Readonly<Record<string, string>>;
  /** The run network, whose gateway is the run's proxy. */
  readonly network: string;
  /**
   * The proxy's address on the run network, as the container's only DNS
   * server: Docker's resolver inside the container then forwards every lookup
   * to the proxy, which answers and records it.
   */
  readonly dns: string;
  /**
   * An SDK setup's agent, which runs a customer's install scripts:
   * always the
   * agent's uid with IPv6 off, and with `noNewPrivileges` nothing in it can
   * gain a privilege, `sudo` included. Absent for a simulation's run.
   */
  readonly setup?: { readonly noNewPrivileges: boolean };
}

/**
 * The two networks one run gets, each made for it alone (runtime LLD 5.1):
 * the run network, a bridge with no address of its own on the host, which
 * the agent's and the browser's containers sit on; and the outside network,
 * through which only the proxy reaches the internet.
 */
export interface RunNetworks {
  readonly run: NetworkAddresses;
  readonly outside: NetworkAddresses;
}

export interface NetworkAddresses {
  readonly name: string;
  /** In CIDR form, such as `10.77.0.0/24`. */
  readonly subnet: string;
  /** What Docker gives every container on the network as its default route. */
  readonly gateway: string;
}

export type CreatedNetworks =
  | { readonly kind: 'created'; readonly networks: RunNetworks }
  | { readonly kind: 'failed'; readonly dockerError: string };

/**
 * The run's network proxy: a container of the run's own image, started with
 * the base image's `argus-network-proxy` in place of the agent's entrypoint,
 * as root with NET_ADMIN and IPv4 forwarding, on both of the run's networks.
 */
interface ProxyRequest {
  readonly name: string;
  readonly image: string;
  readonly networks: RunNetworks;
  /**
   * Connections to it pass through untouched: model calls are the gateway's.
   * Absent for an install probe, which calls no model.
   */
  readonly gateway: SimulationGatewayAddress | undefined;
  /**
   * The assignment's `proxy` value as one JSON text. It holds the test key and
   * password, so it is passed through this process's environment, never argv.
   */
  readonly proxyInput: string;
  /** The run's `ca/`, where the proxy writes its CA's public half. */
  readonly caDir: string;
  /**
   * The test side's proxy rules as a file on this host, mounted read-only at
   * `PROXY_RULES_PATH` in the proxy container alone, so the agent never sees
   * an edit except through the proxy. Absent for an install probe.
   */
  readonly rulesFile?: string;
  /**
   * The run's seen-secrets file on this host, mounted writable at
   * `SEEN_SECRETS_PATH` in the proxy container alone: the credentials it
   * holds are never where the agent could read them. Absent for an install
   * probe, whose network is not stored.
   */
  readonly seenSecretsFile?: string;
  /**
   * An SDK setup's proxy (`network-proxy.sh`'s setup mode): the only names
   * the agent may reach over TLS beside the gateway's load balancer. Absent
   * for a simulation's, which records and blocks nothing.
   */
  readonly setup?: { readonly allowedHosts: readonly string[] };
}

/**
 * An install probe's container (runtime LLD 11): the do-nothing image on the
 * probe's run network, as the agent's uid, with `argus-probe` in place of the
 * agent's entrypoint. The install command is not secret, so it is argv.
 */
interface ProbeRequest {
  readonly name: string;
  readonly image: string;
  readonly network: string;
  readonly dns: string;
  /** The probe's `ca/`, read-only. */
  readonly caDir: string;
  readonly cli: string;
  readonly installCommand: string;
}

/**
 * The run's browser: the browser image this runner was deployed with, on the
 * run network as the agent is, as the agent's uid.
 */
interface BrowserRequest {
  readonly name: string;
  readonly image: string;
  readonly network: string;
  readonly dns: string;
  /** The run's `ca/`, read-only. */
  readonly caDir: string;
  /** The run's `browser/`, which the browser container fills. */
  readonly browserDir: string;
}

/** A command run in the proxy container: `argus-setup prepare` or `state-read`. */
interface ProxyExecRequest {
  readonly name: string;
  readonly argv: readonly string[];
  /** The assignment's `proxy` value, through this process's environment. */
  readonly proxyInput: string;
  /**
   * Hosts the command reaches directly, not through mitmproxy: the browser's
   * CDP endpoint and the credential gateway. Neither is the product, and a
   * persona call through mitmproxy would be recorded with the run's token in
   * its URL.
   */
  readonly direct: readonly string[];
  /** Where the command's stdout goes, as it is written. */
  readonly output: Writable;
}

export type ProxyExec =
  | {
      readonly kind: 'exited';
      readonly exitCode: number;
      /** The command's own error output, which says why it failed. */
      readonly stderr: string;
    }
  | { readonly kind: 'failed'; readonly dockerError: string };

export type CommittedOverlay =
  | { readonly kind: 'committed'; readonly commit: string }
  /**
   * The overlay holds a link, an absolute path or a `..`, or something that
   * is not a file or a directory: nothing was unpacked. `members` names each.
   */
  | { readonly kind: 'refused'; readonly members: string }
  | { readonly kind: 'failed'; readonly dockerError: string };

export type NetworkAddress =
  | { readonly kind: 'found'; readonly address: string }
  | { readonly kind: 'failed'; readonly dockerError: string };

export interface StartedContainer {
  /**
   * The agent's event stream. Never `docker logs`: that file is capped on
   * most hosts and discards the *beginning* of a long run silently.
   */
  readonly events: Readable;
  /**
   * The container's raw stderr. It is handed over undrained, and the caller
   * puts `errorTail` in the same pipeline: a transform piped in here instead
   * would sit outside whatever the caller builds, so a destination failure
   * would strand this stream with no consumer, fill the pipe, and block the
   * container on its next write forever.
   */
  readonly errors: Readable;
  /** Belongs in the caller's stderr pipeline. Feeds `recentErrors`. */
  readonly errorTail: Transform;
  /**
   * Resolves when the container's process has exited and both streams closed,
   * however it ended -- including a `docker` that could not be launched at
   * all, which is reported through `recentErrors` rather than by rejecting.
   * Nothing here decides anything, and a rejection would be a decision.
   */
  readonly finished: Promise<void>;
  /**
   * The tail of what went to stderr, kept so that a refusal can be reported in
   * Docker's own words. When `docker run` will not start a container it
   * explains itself on the same stream the container's own errors use, and by
   * the time we discover no container exists that stream is already written
   * away to the record.
   */
  recentErrors(): string;
  /**
   * Whether the container ever wrote a byte to stdout. A fact the runner
   * holds, and the only honest way to tell a container that never existed from
   * one that ran and whose exit we then failed to read. Stdout only: `docker
   * run` explains its own refusal on stderr, so a byte there is no proof that a
   * container ever existed.
   */
  producedOutput(): boolean;
  /**
   * Settles when the first byte reaches stdout, and never for a container
   * that writes none: wait on it beside `finished`, never alone.
   */
  readonly firstOutput: Promise<void>;
}

type ImageCheck =
  | { readonly kind: 'present' }
  | { readonly kind: 'unavailable'; readonly dockerError: string };

export type ContainerExit =
  | {
      readonly kind: 'exited';
      readonly exitCode: number;
      readonly outOfMemory: boolean;
    }
  /** The client we were reading through died and left the container alive. */
  | { readonly kind: 'still-running' }
  /**
   * Docker created the container and could not start it: an entrypoint that
   * is not there, an image built for another CPU. It still writes 127 into the
   * exit code -- which a shell entrypoint also exits with -- and puts the
   * reason in the state's `Error`.
   */
  | { readonly kind: 'never-started'; readonly dockerError: string }
  /**
   * There is no such container. Nothing here passes `--rm`, so one that is not
   * there was never created: `docker run` refused before it existed.
   */
  | { readonly kind: 'never-created'; readonly dockerError: string }
  | { readonly kind: 'unknown'; readonly dockerError: string };

/**
 * Two channels, not one. Every command issued is a trace an operator asks
 * for; something that went wrong is not, and must never depend on having
 * asked. Collapsing them is how a failed `docker kill` becomes invisible.
 *
 * Nothing here retries a command that failed, so a problem is logged at
 * `error` and reported.
 */
export interface ContainerObserver {
  command(line: string): void;
  problem(error: Error): void;
}

/** A `docker` command that failed, in Docker's own words. */
export class DockerCommandError extends Error {
  override readonly name = 'DockerCommandError';

  constructor(
    message: string,
    /** The container it was about: an attempt's, or its network proxy's. */
    readonly container: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type CopiedCode =
  | { readonly kind: 'copied' }
  | { readonly kind: 'failed'; readonly dockerError: string };

export interface ContainerRuntime {
  ensureImage(image: string): Promise<ImageCheck>;
  /**
   * The prepared repository image's whole `/workspace` and `/home/agent`,
   * copied into the run's own folders, owned by the agent's uid.
   */
  copyPreparedCode(request: {
    readonly preparedImage: string;
    readonly workspaceDir: string;
    readonly homeDir: string;
  }): Promise<CopiedCode>;
  /**
   * The workflow's overlay unpacked over the run's code and committed, in a
   * container of the run image as the agent's uid; the commit it made.
   */
  commitOverlay(request: {
    readonly image: string;
    readonly workspace: RunWorkspace;
    /** The overlay tar, on this host. */
    readonly overlay: string;
  }): Promise<CommittedOverlay>;
  /** The run network and the outside network, made for one run. */
  createRunNetworks(request: {
    readonly run: string;
    readonly outside: string;
    /**
     * The Linux bridge names Docker gives the two networks. An SDK setup's
     * are fixed (`setupBridgeNames`), because its host's firewall knows a
     * bridge by its name; a simulation's are Docker's own.
     */
    readonly bridges?: { readonly run: string; readonly outside: string };
  }): Promise<CreatedNetworks>;
  /**
   * One network with internet access and no proxy, for a connector
   * inspection's browser (runtime LLD 26).
   */
  createOutsideNetwork(
    name: string,
  ): Promise<
    | { readonly kind: 'created'; readonly network: string }
    | { readonly kind: 'failed'; readonly dockerError: string }
  >;
  /** Never rejects: a network that would not go is reported to the observer. */
  removeNetworks(names: readonly string[]): Promise<void>;
  /**
   * Started before anything else on the run network, as its gateway. Its
   * stdout is one line per exchange, connection and lookup; its first line
   * says it is listening, once its CA is in `ca/`.
   */
  startProxy(request: ProxyRequest): StartedContainer;
  /**
   * After the proxy and before the agent. Its first line on stdout says its
   * CDP endpoint is up.
   */
  startBrowser(request: BrowserRequest): StartedContainer;
  /**
   * A connector inspection's browser: the browser image on its own outside
   * network, with no proxy in front of it, so nothing it sends is recorded --
   * a token minted mid-sign-in must never reach a stored file. The runner
   * process drives it over CDP at its address on that network.
   */
  startInspectionBrowser(
    request: Omit<BrowserRequest, 'dns'>,
  ): StartedContainer;
  /**
   * After the probe's proxy. Its stdout is one JSON line per `--help` read,
   * or one `{ "failed": … }` line when the install failed.
   */
  startProbe(request: ProbeRequest): StartedContainer;
  /** A container's address on one network, read back from Docker. */
  addressOn(name: string, network: string): Promise<NetworkAddress>;
  /** Never rejects: Docker's refusal is the `failed` answer. */
  execInProxy(request: ProxyExecRequest): Promise<ProxyExec>;
  start(request: ContainerRequest): StartedContainer;
  /** Never rejects: a stop or kill that failed is reported to the observer. */
  stop(name: string, graceSeconds: number): Promise<void>;
  readExit(name: string): Promise<ContainerExit>;
  remove(name: string): Promise<void>;
}

export function createContainerRuntime(
  dockerBinary: string,
  observe: ContainerObserver,
  /** {@link runnerOwner}: set on every container and network this makes. */
  owner: string,
  /** `name:address`, each set on every run's proxy as `--add-host`. */
  extraHosts: readonly string[] = [],
  /** Comma-separated CIDRs reserved for the internal gateway ALB. */
  gatewayAlbCidrs?: string,
  placement: Placement = {},
): ContainerRuntime {
  const capture = (argv: readonly string[]): Promise<DockerResult> =>
    runDocker(dockerBinary, argv, { observe });
  const ownerLabel = ownerLabels(owner, placement);
  const runCommand = runCommandFor(owner, placement);

  /** One network made, and the subnet and gateway Docker gave it. */
  const createNetwork = async (
    name: string,
    options: readonly string[],
  ): Promise<
    | { readonly kind: 'made'; readonly addresses: NetworkAddresses }
    | { readonly kind: 'failed'; readonly dockerError: string }
  > => {
    const made = await capture([
      'network',
      'create',
      ...ownerLabel,
      ...options,
      name,
    ]);
    if (made.code !== 0) {
      return {
        kind: 'failed',
        dockerError: `creating the network ${name} failed: ${dockerWords(made)}`,
      };
    }
    const inspected = await capture([
      'network',
      'inspect',
      '--format',
      '{{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{"\\n"}}{{end}}',
      name,
    ]);
    const ipv4 = inspected.stdout
      .split('\n')
      .map((line) => line.trim().split(' '))
      .find(
        ([subnet]) =>
          subnet !== undefined && /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(subnet),
      );
    const [subnet, gateway] = ipv4 ?? [];
    if (inspected.code !== 0 || subnet === undefined || gateway === undefined) {
      await capture(['network', 'rm', name]);
      return {
        kind: 'failed',
        dockerError:
          inspected.code === 0
            ? `the network ${name} was given no IPv4 subnet and gateway: ${inspected.stdout}`
            : `reading the network ${name} back failed: ${dockerWords(inspected)}`,
      };
    }
    return { kind: 'made', addresses: { name, subnet, gateway } };
  };

  /**
   * One container started and attached to, so both its streams are read as
   * they are written. Never rejects, as the rest of this runtime: a `docker`
   * that could not be launched is folded into `recentErrors`.
   */
  function attach(
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ): StartedContainer {
    observe.command(`${dockerBinary} ${argv.join(' ')}`);
    const child = spawn(dockerBinary, [...argv], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...environment },
    });

    const tail = tailingTransform(TAIL_BYTES);
    let sawOutput = false;
    let noticeOutput = (): void => undefined;
    const firstOutput = new Promise<void>((resolve) => {
      noticeOutput = resolve;
    });
    const notice = (): void => {
      sawOutput = true;
      noticeOutput();
    };
    child.stdout.once('data', notice);

    // A binary that is not there, or a daemon that is not running, fails the
    // spawn itself rather than the container, and says so in an `error`
    // event instead of on stderr. It is the same kind of fact, so it is
    // folded into the same place.
    const finished = once(child, 'close')
      .then(() => undefined)
      .catch((error: unknown) => {
        tail.add(describe(error));
      });

    return {
      events: child.stdout,
      errors: child.stderr,
      errorTail: tail.stream,
      finished,
      recentErrors: tail.text,
      producedOutput: () => sawOutput,
      firstOutput,
    };
  }

  return {
    ensureImage(image) {
      return ensureImage(capture, image);
    },

    /**
     * A container of the prepared image, run once as the agent's uid, copies
     * what the image holds into the run's folders; the run's container then
     * mounts those folders over the same paths. Copied rather than used in
     * place, because the folders are what outlive the container: what the
     * agent changed is read from them after it has gone, and the home is
     * where a large tool result is offloaded.
     *
     * As the agent's uid, so everything written is the agent's: on Linux a
     * bind mount keeps the owner a file was written with, and a tree owned by
     * anyone else is one the agent cannot edit and git refuses outright as
     * dubiously owned. `cp -a` keeps what the image recorded -- modes, so an
     * executable script stays one and git sees nothing changed; links, as
     * links; timestamps.
     *
     * Each entry is copied, never the folder itself: `cp -a <dir>/.` also
     * copies the source directory's own mode and times onto the mount point,
     * which on Linux is this process's directory, not the agent's, and
     * changing it is refused.
     */
    async copyPreparedCode(request) {
      const copied = await capture([
        ...runCommand(),
        // Unlike a run's: nothing is read back from this container, and
        // whether the copy worked is its exit code, with cp's or Docker's own
        // words on stderr either way.
        '--rm',
        '--user',
        `${String(AGENT_UID)}:${String(AGENT_UID)}`,
        ...mount(request.workspaceDir, '/into/workspace', false),
        ...mount(request.homeDir, '/into/home', false),
        '--entrypoint',
        'sh',
        request.preparedImage,
        '-c',
        [
          `find ${SIMULATION_PROJECT_FOLDER} -mindepth 1 -maxdepth 1 -exec cp -a -t /into/workspace {} +`,
          'find /home/agent -mindepth 1 -maxdepth 1 -exec cp -a -t /into/home {} +',
        ].join(' && '),
      ]);
      return copied.code === 0
        ? { kind: 'copied' }
        : { kind: 'failed', dockerError: dockerWords(copied) };
    },

    async commitOverlay(request) {
      const committed = await capture([
        ...runCommand(),
        '--rm',
        '--user',
        `${String(AGENT_UID)}:${String(AGENT_UID)}`,
        // Git needs no network to commit, so this container has none.
        '--network',
        'none',
        ...mount(request.workspace.code, SIMULATION_PROJECT_FOLDER, false),
        // The library makes `/output/session` as it is sourced.
        ...mount(request.workspace.output, '/output', false),
        ...mount(request.overlay, OVERLAY_PATH, true),
        '--entrypoint',
        'bash',
        request.image,
        '-c',
        `source /usr/local/lib/argus-entrypoint-lib.sh && commit_overlay ${OVERLAY_PATH}`,
      ]);
      // `commit_overlay`'s own exit for an overlay it will not unpack.
      if (committed.code === 3) {
        return { kind: 'refused', members: committed.stderr.trim() };
      }
      if (committed.code !== 0) {
        return { kind: 'failed', dockerError: dockerWords(committed) };
      }
      return COMMIT.test(committed.stdout)
        ? { kind: 'committed', commit: committed.stdout }
        : {
            kind: 'failed',
            dockerError: `committing the overlay printed no commit: ${committed.stdout}`,
          };
    },

    /**
     * The run network and the outside network, each with a subnet Docker
     * picks from its address pools, read back with `docker network inspect`
     * (runtime LLD 5.1). Two runs on one host can never be given the same
     * subnet, and the runner keeps no allocation of its own. Each run takes
     * two of the host's pools, so the pools Docker is configured with set how
     * many runs a host can hold at once (the runner host's first-boot script
     * says how many, and how to widen them).
     *
     * The run network is a bridge whose host side holds no address
     * (`inhibit_ipv4`), so the proxy can take the gateway's; Docker still
     * names a gateway for it, which the proxy adds to its own interface. The
     * outside network is an ordinary bridge. If the second cannot be made,
     * the first is removed again.
     */
    async createRunNetworks(request) {
      const bridge = (name: string | undefined): string[] =>
        name === undefined
          ? []
          : ['-o', `com.docker.network.bridge.name=${name}`];
      const run = await createNetwork(request.run, [
        '-o',
        'com.docker.network.bridge.inhibit_ipv4=true',
        ...bridge(request.bridges?.run),
      ]);
      if (run.kind === 'failed') return run;
      const outside = await createNetwork(
        request.outside,
        bridge(request.bridges?.outside),
      );
      if (outside.kind === 'failed') {
        await capture(['network', 'rm', request.run]);
        return outside;
      }
      return {
        kind: 'created',
        networks: { run: run.addresses, outside: outside.addresses },
      };
    },

    async createOutsideNetwork(name) {
      const made = await createNetwork(name, []);
      return made.kind === 'failed'
        ? made
        : { kind: 'created', network: made.addresses.name };
    },

    async removeNetworks(names) {
      for (const name of names) {
        // One at a time and each reported: a network still holding an
        // endpoint is refused, and that is a host filling up.
        const removed = await capture(['network', 'rm', name]);
        if (removed.code !== 0) {
          observe.problem(
            new DockerCommandError(
              `removing the network failed: ${dockerWords(removed)}`,
              name,
            ),
          );
        }
      }
    },

    startProxy(request) {
      const { run, outside } = request.networks;
      return attach(
        [
          ...runCommand(request.name),
          // As for the agent's container: stopping it is this process's
          // decision, never a signal that happened to reach the client.
          '--sig-proxy=false',
          // To take the run network's gateway address and set the rules that
          // send the run's connections through it; to forward what it does
          // not intercept. The agent's and the browser's containers are never
          // given this, and the rules are in this container's namespace.
          '--cap-add',
          'NET_ADMIN',
          '--sysctl',
          'net.ipv4.ip_forward=1',
          ...(request.setup === undefined ? [] : IPV6_OFF),
          '--user',
          '0:0',
          '--network',
          run.name,
          '--network',
          outside.name,
          ...mount(request.caDir, '/ca', false),
          ...(request.rulesFile === undefined
            ? []
            : mount(request.rulesFile, PROXY_RULES_PATH, true)),
          ...(request.seenSecretsFile === undefined
            ? []
            : mount(request.seenSecretsFile, SEEN_SECRETS_PATH, false)),
          ...PROXY_ENVIRONMENT.flatMap((name) => ['--env', name]),
          ...(request.setup === undefined
            ? []
            : SETUP_PROXY_ENVIRONMENT.flatMap((name) => ['--env', name])),
          ...extraHosts.flatMap((host) => ['--add-host', host]),
          '--entrypoint',
          '/usr/local/bin/argus-network-proxy',
          request.image,
        ],
        {
          ARGUS_RUN_SUBNET: run.subnet,
          ARGUS_RUN_GATEWAY: run.gateway,
          ARGUS_OUTSIDE_SUBNET: outside.subnet,
          ARGUS_OUTSIDE_GATEWAY: outside.gateway,
          ARGUS_PROXY: request.proxyInput,
          ...(request.gateway
            ? {
                ARGUS_GATEWAY_HOST: request.gateway.host,
                ARGUS_GATEWAY_PORT: String(request.gateway.port),
                ...(gatewayAlbCidrs === undefined
                  ? {}
                  : { ARGUS_GATEWAY_ALB_CIDRS: gatewayAlbCidrs }),
              }
            : {}),
          ...(request.setup === undefined
            ? {}
            : {
                ARGUS_PROXY_MODE: 'setup',
                ARGUS_SETUP_ALLOWED_HOSTS: request.setup.allowedHosts.join(','),
              }),
        },
      );
    },

    startProbe(request) {
      return attach(
        [
          ...runCommand(request.name),
          '--sig-proxy=false',
          '--user',
          `${String(AGENT_UID)}:${String(AGENT_UID)}`,
          ...onRunNetwork(request.network, request.dns),
          ...mount(request.caDir, '/ca', true),
          ...extraHosts.flatMap((host) => ['--add-host', host]),
          '--entrypoint',
          '/usr/local/bin/argus-probe',
          request.image,
          request.cli,
          request.installCommand,
        ],
        {},
      );
    },

    startBrowser(request) {
      return attach(
        [
          ...runCommand(request.name),
          '--sig-proxy=false',
          '--user',
          `${String(AGENT_UID)}:${String(AGENT_UID)}`,
          ...onRunNetwork(request.network, request.dns),
          ...mount(request.caDir, '/ca', true),
          ...mount(request.browserDir, '/browser', false),
          ...extraHosts.flatMap((host) => ['--add-host', host]),
          request.image,
        ],
        {},
      );
    },

    startInspectionBrowser(request) {
      return attach(
        [
          ...runCommand(request.name),
          '--sig-proxy=false',
          '--user',
          `${String(AGENT_UID)}:${String(AGENT_UID)}`,
          '--network',
          request.network,
          '--cap-drop',
          'NET_RAW',
          ...mount(request.caDir, '/ca', true),
          ...mount(request.browserDir, '/browser', false),
          ...extraHosts.flatMap((host) => ['--add-host', host]),
          request.image,
        ],
        {},
      );
    },

    async addressOn(name, network) {
      const inspected = await capture([
        'inspect',
        '--format',
        `{{(index .NetworkSettings.Networks ${JSON.stringify(network)}).IPAddress}}`,
        name,
      ]);
      if (inspected.code !== 0) {
        return { kind: 'failed', dockerError: dockerWords(inspected) };
      }
      return inspected.stdout === ''
        ? {
            kind: 'failed',
            dockerError: `${name} has no address on ${network}`,
          }
        : { kind: 'found', address: inspected.stdout };
    },

    async execInProxy(request) {
      const argv = [
        'exec',
        ...SETUP_ENVIRONMENT.flatMap((name) => ['--env', name]),
        '--env',
        'ARGUS_PROXY',
        '--env',
        'NO_PROXY',
        request.name,
        ...request.argv,
      ];
      observe.command(`${dockerBinary} ${argv.join(' ')}`);
      try {
        const child = spawn(dockerBinary, argv, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            ...SETUP_VALUES,
            ARGUS_PROXY: request.proxyInput,
            NO_PROXY: request.direct.join(','),
          },
        });
        const stderr: Buffer[] = [];
        child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
        const [, [code, signal]] = await Promise.all([
          pipeline(child.stdout, request.output),
          once(child, 'close') as Promise<
            [number | null, NodeJS.Signals | null]
          >,
        ]);
        const words = Buffer.concat(stderr).toString('utf8').trim();
        if (code === null) {
          return {
            kind: 'failed',
            dockerError: words || `docker was killed by ${String(signal)}`,
          };
        }
        return { kind: 'exited', exitCode: code, stderr: words };
      } catch (error: unknown) {
        return { kind: 'failed', dockerError: describe(error) };
      }
    },

    start(request) {
      return attach(
        [
          ...runCommand(request.name),
          // The client sits in this process's group, so a Ctrl-C at the
          // terminal -- or a service stop that signals every process --
          // reaches it too, and by default it forwards the signal into the
          // container. The entrypoint then stops the agent and exits 143,
          // which reads as the agent's own failure: final, and never retried.
          // Stopping a container is this process's decision, made with
          // `docker stop`.
          '--sig-proxy=false',
          // No --rm: the container has to survive its own exit long enough to
          // be asked how it ended. `docker run` reports 125/126/127 when *it*
          // fails, and those collide with codes a shell entrypoint genuinely
          // produces, so a broken image would otherwise be misread as a
          // Docker fault.
          ...mount(request.workspace.input, '/input', true),
          ...mount(request.workspace.code, SIMULATION_PROJECT_FOLDER, false),
          ...mount(request.workspace.home, '/home/agent', false),
          ...mount(request.workspace.output, '/output', false),
          ...mount(request.workspace.ca, '/ca', true),
          // The value is passed through this process's environment rather
          // than in argv, so a credential never appears in a process listing
          // on the host we have deliberately allowed arbitrary code to run on.
          ...Object.keys(request.environment).flatMap((name) => [
            '--env',
            name,
          ]),
          // Egress is open by design, because a run made under reduced
          // conditions does not describe a customer's experience: the proxy
          // passes every connection on to where it was going, and records it.
          // A setup's proxy is the exception (`network-proxy.sh`).
          ...onRunNetwork(request.network, request.dns),
          ...(request.setup === undefined ? [] : setupHardening(request.setup)),
          ...extraHosts.flatMap((host) => ['--add-host', host]),
          request.image,
        ],
        request.environment,
      );
    },

    async stop(name, graceSeconds) {
      // Every caller fires this and moves on, so a rejection would reach no
      // one: a `docker` that cannot even be spawned -- a host out of file
      // descriptors -- is reported here, like any other stop that failed.
      try {
        // `-t`, the one spelling every client knows: `--timeout` arrived in
        // the client 28, and the runner image ships 27. Its failure was a
        // kill at every stop, so no grace and an incomplete record.
        const stopped = await capture([
          'stop',
          '-t',
          String(graceSeconds),
          name,
        ]);
        if (stopped.code === 0) return;

        // The budget has already expired, so a container that will not stop
        // is a run with no end. Escalate rather than log and hope.
        observe.problem(
          new DockerCommandError(
            `stopping the container failed: ${dockerWords(stopped)}`,
            name,
          ),
        );
        const killed = await capture(['kill', name]);
        if (killed.code !== 0) {
          observe.problem(
            new DockerCommandError(
              `killing the container failed: ${dockerWords(killed)}`,
              name,
            ),
          );
        }
      } catch (error: unknown) {
        observe.problem(
          new DockerCommandError(
            `stopping the container failed: ${describe(error)}`,
            name,
            { cause: error },
          ),
        );
      }
    },

    async readExit(name) {
      // `State.Running` is asked for because the client closing does not mean
      // the container stopped. Reading an exit code off a container that is
      // still working reports 0, and a run mid-flight becomes "finished".
      //
      // `Status`, `StartedAt` and `Error` because Docker writes 127 into
      // `ExitCode` for a container it created and then could not start, and
      // keeps the reason in `Error`. Read as an exit code alone, that is an
      // agent failing a run it never started. `Error` is last because it is
      // the one field with spaces in it.
      const inspected = await capture([
        'inspect',
        '--format',
        '{{.State.ExitCode}} {{.State.OOMKilled}} {{.State.Running}} {{.State.Status}} {{.State.StartedAt}} {{.State.Error}}',
        name,
      ]);
      if (inspected.code !== 0) {
        // Asked directly rather than read from inspect's wording: a container
        // that is not listed was never created, because nothing here removes
        // one before its exit has been read.
        const listed = await capture([
          'ps',
          '--all',
          '--filter',
          `name=^${name}$`,
          '--format',
          '{{.Names}}',
        ]);
        const dockerError = dockerWords(inspected);
        return listed.code === 0 && listed.stdout === ''
          ? { kind: 'never-created', dockerError }
          : { kind: 'unknown', dockerError };
      }

      const [code, oom, running, status, , ...error] =
        inspected.stdout.split(' ');
      if (running === 'true') return { kind: 'still-running' };
      if (status === 'created') {
        return {
          kind: 'never-started',
          dockerError:
            error.join(' ') || `docker inspect returned ${inspected.stdout}`,
        };
      }
      const exitCode = Number(code);
      if (!Number.isInteger(exitCode)) {
        return {
          kind: 'unknown',
          dockerError: `docker inspect returned ${inspected.stdout}`,
        };
      }
      return { kind: 'exited', exitCode, outOfMemory: oom === 'true' };
    },

    async remove(name) {
      const removed = await capture(['rm', '--force', name]);
      if (removed.code !== 0) {
        // Cleanup is housekeeping: it never changes how the run ended. It is
        // still surfaced, because a container that will not go away is a host
        // filling up, which nobody discovers from an ending.
        observe.problem(
          new DockerCommandError(
            `removing the container failed: ${dockerWords(removed)}`,
            name,
          ),
        );
      }
    },
  };
}

/**
 * Ask before acting, the way a person would. A pull that runs while the
 * container is already starting charges its minutes to the agent's time
 * budget and writes its progress into the run's stderr, which is the one
 * file whose whole value is that a failure's diagnosis is alone in it.
 */
async function ensureImage(
  capture: (argv: readonly string[]) => Promise<DockerResult>,
  image: string,
): Promise<ImageCheck> {
  const present = await capture(['image', 'inspect', image]);
  if (present.code === 0) return { kind: 'present' };

  const pulled = await capture(['pull', image]);
  return pulled.code === 0
    ? { kind: 'present' }
    : { kind: 'unavailable', dockerError: dockerWords(pulled) };
}

/**
 * The uid the base image gives its `agent` user (`images/base/Dockerfile`).
 * Everything a run's container can write is owned by it.
 */
const AGENT_UID = 10001;

/** Where the overlay tar is mounted in the container that commits it. */
const OVERLAY_PATH = '/overlay.tar';

/** Both git object formats: what `git rev-parse HEAD` prints. */
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/** What `network-proxy.sh` and the addon read, passed by name only. */
const PROXY_ENVIRONMENT = [
  'ARGUS_RUN_SUBNET',
  'ARGUS_RUN_GATEWAY',
  'ARGUS_OUTSIDE_SUBNET',
  'ARGUS_OUTSIDE_GATEWAY',
  'ARGUS_PROXY',
  'ARGUS_GATEWAY_HOST',
  'ARGUS_GATEWAY_PORT',
  'ARGUS_GATEWAY_ALB_CIDRS',
] as const;

/** What a setup's proxy reads beside those (`network-proxy.sh`'s setup mode). */
const SETUP_PROXY_ENVIRONMENT = [
  'ARGUS_PROXY_MODE',
  'ARGUS_SETUP_ALLOWED_HOSTS',
] as const;

/** IPv6 off in a container's own namespace, whatever its networks allow. */
const IPV6_OFF = ['--sysctl', 'net.ipv6.conf.all.disable_ipv6=1'];

/**
 * An SDK setup's agent container: the agent's uid whatever the image says,
 * IPv6 off, and with `noNewPrivileges` no `sudo` and no setuid program can
 * raise anything in it (HLD Q10). The proxy and the host's firewall still
 * decide where it can reach.
 */
function setupHardening(setup: {
  readonly noNewPrivileges: boolean;
}): string[] {
  return [
    '--user',
    `${String(AGENT_UID)}:${String(AGENT_UID)}`,
    ...IPV6_OFF,
    ...(setup.noNewPrivileges ? ['--security-opt', 'no-new-privileges'] : []),
  ];
}

/**
 * How `argus-setup` reaches mitmproxy: a process in the proxy container
 * connects through OUTPUT, which no redirect rule sees, so it uses
 * mitmproxy's second listener, an explicit proxy on the container's own
 * loopback, through Node's built-in proxy support (runtime LLD 5.4).
 */
const SETUP_VALUES = {
  NODE_USE_ENV_PROXY: '1',
  HTTPS_PROXY: 'http://127.0.0.1:8081',
  HTTP_PROXY: 'http://127.0.0.1:8081',
  NODE_EXTRA_CA_CERTS: '/ca/run-ca.pem',
} as const;
const SETUP_ENVIRONMENT = Object.keys(SETUP_VALUES);

/**
 * A container that sits on the run network: the agent's and the browser's.
 * Its default route is the proxy, which holds the gateway address; its one
 * DNS server is the proxy; and it can send no raw packet, which Docker
 * otherwise allows. It never holds NET_ADMIN, so its root can change neither
 * its route nor its address (runtime LLD 5.1).
 */
function onRunNetwork(network: string, dns: string): string[] {
  return ['--network', network, '--dns', dns, '--cap-drop', 'NET_RAW'];
}

export type BuiltImage =
  | { readonly kind: 'built' }
  | { readonly kind: 'failed'; readonly dockerError: string };

export type PushedImage =
  | {
      readonly kind: 'pushed';
      /** The repository, without a tag. */
      readonly imageReference: string;
      /** What the registry returned, which is what a run pulls by. */
      readonly imageDigest: string;
    }
  | { readonly kind: 'failed'; readonly dockerError: string };

/**
 * Builds and pushes prepared repository images. Apart from the runtime because
 * no run needs it: a preparation is a second kind of work, and a run only ever
 * pulls what one of these pushed.
 */
export interface PreparedImageBuilder {
  /** Always asks the registry, so a tag pushed again is what is used. */
  pull(image: string): Promise<ImageCheck>;
  /**
   * The repository at one commit in `/workspace`, owned by the agent, with
   * its setup command already run as the agent: `FROM` the run base, so every
   * run of every agent starts from the same machine with the same code.
   */
  build(
    request: {
      /** Already pulled: `pull` was asked first. */
      readonly baseImage: string;
      /** Sent to the daemon whole. Holds the clone and nothing else. */
      readonly contextDir: string;
      /** The clone, inside `contextDir`. */
      readonly codeDir: string;
      readonly setupCommand: string | undefined;
      readonly commit: string;
      /** `<repository>:<tag>`. */
      readonly tag: string;
    },
    signal: AbortSignal,
  ): Promise<BuiltImage>;
  push(
    request: { readonly repository: string; readonly tag: string },
    signal: AbortSignal,
  ): Promise<PushedImage>;
}

export function createPreparedImageBuilder(
  dockerBinary: string,
  observe: Pick<ContainerObserver, 'command'>,
  slot?: {
    readonly slice: string;
    readonly cpuMillicores: number;
    readonly memoryMiB: number;
  },
): PreparedImageBuilder {
  const capture = (
    argv: readonly string[],
    options: {
      input?: string;
      signal?: AbortSignal;
      env?: NodeJS.ProcessEnv;
    } = {},
  ): Promise<DockerResult> =>
    runDocker(dockerBinary, argv, { observe, ...options });

  return {
    async pull(image) {
      const pulled = await capture(['pull', image]);
      return pulled.code === 0
        ? { kind: 'present' }
        : { kind: 'unavailable', dockerError: dockerWords(pulled) };
    },

    /**
     * Against the host's own daemon and its own image store, as
     * `images/build.sh` builds the run images: the base was just pulled into
     * that store, and a builder running in a container of its own would not
     * see it.
     *
     * The Dockerfile is generated here and handed over on stdin, never
     * written into the clone, and the clone is a folder inside the context
     * rather than the context itself: a repository's own `Dockerfile` cannot
     * replace this one, and its own `.dockerignore` -- which is read only at
     * the context's root -- cannot leave anything out. Nothing is left out:
     * `.git` above all, because agents use `git log` and `git blame`.
     */
    async build(request, signal) {
      const code = relative(request.contextDir, request.codeDir);
      const dockerfile = [
        `FROM ${request.baseImage}`,
        `LABEL org.opencontainers.image.revision=${request.commit}`,
        // The base makes `/workspace` as root, and `COPY --chown` gives the
        // agent what it copies but not the directory it copies into -- so a
        // setup command could not create `node_modules` beside the code.
        `RUN chown ${String(AGENT_UID)}:${String(AGENT_UID)} ${SIMULATION_PROJECT_FOLDER}`,
        `COPY --chown=${String(AGENT_UID)}:${String(AGENT_UID)} ${code}/ ${SIMULATION_PROJECT_FOLDER}/`,
        'USER agent',
        `WORKDIR ${SIMULATION_PROJECT_FOLDER}`,
        // A login shell, so the setup command finds what the agent will: the
        // base's PATH and the profile the agent's own shell reads. The exec
        // form, so the command reaches bash exactly as it was written --
        // JSON-encoded, nothing in it is read by the Dockerfile parser.
        ...(request.setupCommand === undefined
          ? []
          : [`RUN ${JSON.stringify(['bash', '-lc', request.setupCommand])}`]),
        '',
      ].join('\n');

      // These legacy-builder limits apply to each RUN step. The slice caps
      // the total, including any process a step leaves inside its container.
      const limits =
        slot === undefined
          ? []
          : [
              `--cgroup-parent=${slot.slice}`,
              '--cpu-period=100000',
              `--cpu-quota=${String(slot.cpuMillicores * 100)}`,
              `--memory=${String(slot.memoryMiB)}m`,
              `--memory-swap=${String(slot.memoryMiB)}m`,
              '--force-rm',
            ];
      const built = await capture(
        [
          'build',
          ...limits,
          '--file',
          '-',
          '--tag',
          request.tag,
          request.contextDir,
        ],
        {
          input: dockerfile,
          signal,
          ...(slot === undefined
            ? {}
            : { env: { ...process.env, DOCKER_BUILDKIT: '0' } }),
        },
      );
      return built.code === 0
        ? { kind: 'built' }
        : { kind: 'failed', dockerError: buildWords(built) };
    },

    /**
     * The digest is read back exactly as `images/build.sh` reads it: the one
     * the registry returned, from the image's `RepoDigests`, for this
     * repository. A digest computed here instead could name an image the
     * registry does not serve.
     */
    async push({ repository, tag }, signal) {
      const pushed = await capture(['push', `${repository}:${tag}`], {
        signal,
      });
      if (pushed.code !== 0) {
        return { kind: 'failed', dockerError: dockerWords(pushed) };
      }
      const inspected = await capture(
        [
          'image',
          'inspect',
          '--format',
          '{{range .RepoDigests}}{{println .}}{{end}}',
          `${repository}:${tag}`,
        ],
        { signal },
      );
      if (inspected.code !== 0) {
        return { kind: 'failed', dockerError: dockerWords(inspected) };
      }
      const digest = inspected.stdout
        .split('\n')
        .find((line) => line.startsWith(`${repository}@`))
        ?.slice(repository.length + 1);
      return digest === undefined
        ? {
            kind: 'failed',
            dockerError: `docker push ${repository}:${tag} succeeded, but the image has no digest from ${repository}: ${inspected.stdout}`,
          }
        : { kind: 'pushed', imageReference: repository, imageDigest: digest };
    },
  };
}

/**
 * A build explains a failing step on stdout or stderr depending on which
 * builder ran it -- BuildKit writes its progress to stderr, the classic
 * builder to stdout -- and the failing setup command's own output is in
 * there. So both are kept, whole.
 */
function buildWords(result: DockerResult): string {
  const words = [result.stdout, result.stderr]
    .filter((part) => part.length > 0)
    .join('\n');
  return words.length > 0 ? words : dockerWords(result);
}

/** Enough to hold the 87 bytes a real refusal turned out to be, many times over. */
const TAIL_BYTES = 4096;

function tailingTransform(limit: number): {
  stream: Transform;
  text: () => string;
  add: (words: string) => void;
} {
  let kept = '';
  // A Transform rather than a `data` listener: a listener would put the stream
  // into flowing mode immediately and silently drop whatever arrived before
  // the caller attached the destination.
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      kept = (kept + chunk.toString('utf8')).slice(-limit);
      done(null, chunk);
    },
  });
  return {
    stream,
    text: () => kept.trim(),
    add: (words) => {
      kept = `${kept}${words}`.slice(-limit);
    },
  };
}

function mount(source: string, target: string, readonly: boolean): string[] {
  const options = `type=bind,source=${source},target=${target}`;
  return ['--mount', readonly ? `${options},readonly` : options];
}

/** How one `docker` command ended. `code` is null when a signal ended it. */
interface DockerResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

function dockerWords(result: DockerResult): string {
  if (result.stderr.length > 0) return result.stderr;
  return result.signal === null
    ? `docker exited ${String(result.code)}`
    : `docker was killed by ${result.signal}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Linux bridge names of one SDK setup's two networks: `argus-srun` and
 * `argus-sout` with the last five hex digits of the attempt's id, the random
 * end of a UUIDv7, which fills Linux's 15 characters. The setup host's own
 * firewall knows a bridge by these prefixes alone: a container on any other bridge,
 * `docker0` or Docker's own `br-…`, sends nothing.
 */
export function setupBridgeNames(attemptId: string): {
  readonly run: string;
  readonly outside: string;
} {
  const tail = attemptId.replaceAll('-', '').slice(-5);
  return { run: `argus-srun${tail}`, outside: `argus-sout${tail}` };
}

export type ClonedRepository =
  | { readonly kind: 'cloned'; readonly commit: string }
  /** git refused: the repository, its branch or the token, in git's words. */
  | { readonly kind: 'refused'; readonly gitError: string }
  | { readonly kind: 'failed'; readonly dockerError: string };

export type CollectedCommits =
  | { readonly kind: 'collected' }
  /**
   * The collector's own refusal, by its exit code (`collect-commits.ts`):
   * the agent left work the collector cannot replay or the publish cannot
   * accept. Nothing it wrote is used.
   */
  | {
      readonly kind: 'refused';
      readonly exitCode: number;
      readonly words: string;
    }
  | { readonly kind: 'failed'; readonly dockerError: string };

/**
 * The one-shot containers an SDK setup runs around its agent, apart from
 * `ContainerRuntime` because simulations do not use them. The clone and
 * collector run as the agent's uid. The cleanup container removes files the
 * runner's uid could not delete.
 */
export interface SetupContainers {
  /**
   * The repository, cloned into `workspaceDir` with a read token that never
   * reaches the agent,
   * and the commit it holds.
   */
  clone(request: {
    readonly name: string;
    readonly image: string;
    /** The setup's outside network, so the host's firewall applies. */
    readonly network: string;
    readonly workspaceDir: string;
    readonly url: string;
    readonly ref: string;
    readonly token: string;
    /** Aborted when nobody is waiting for the clone any more. */
    readonly stop: AbortSignal;
  }): Promise<ClonedRepository>;
  /**
   * The agent's commits, read by `collect-commits.ts` from `workspaceDir`
   * into `collectDir` once the agent has stopped. git runs in the agent's
   * repository only in this isolated container, after it restores the
   * clone's configuration.
   */
  collect(request: {
    readonly name: string;
    readonly image: string;
    readonly workspaceDir: string;
    readonly collectDir: string;
    /** The collector on this host, mounted read-only. */
    readonly script: string;
    /** The clone's original Git configuration, mounted read-only. */
    readonly config: string;
    readonly argv: readonly string[];
    readonly stop: AbortSignal;
  }): Promise<CollectedCommits>;
  /** Empties only this attempt's directory, preserving its host-owned root. */
  emptyFolder(request: {
    readonly name: string;
    readonly image: string;
    readonly folder: string;
  }): Promise<void>;
}

/** How long a stopped one-shot container waits between two removals of its container. */
const REMOVE_AGAIN_MS = 250;

/** `docker run`'s own exits, which a shell entrypoint can also produce. */
const DOCKER_RUN_EXITS = new Set([125, 126, 127]);

export function createSetupContainers(
  dockerBinary: string,
  observe: ContainerObserver,
  owner: string,
  placement: Placement = {},
): SetupContainers {
  const runCommand = runCommandFor(owner, placement);
  const unprivileged = [
    '--user',
    `${String(AGENT_UID)}:${String(AGENT_UID)}`,
    '--security-opt',
    'no-new-privileges',
  ];

  async function removeOnStop(
    result: Promise<DockerResult>,
    { name, stop }: { readonly name: string; readonly stop: AbortSignal },
  ): Promise<DockerResult> {
    // A removal can arrive before Docker has made the container. Repeat
    // until docker run has ended so a late creation cannot escape the stop.
    const state = { running: true };
    const removeUntilEnded = async (): Promise<void> => {
      while (state.running) {
        await runDocker(dockerBinary, ['rm', '--force', name], { observe });
        await new Promise((resolve) => setTimeout(resolve, REMOVE_AGAIN_MS));
      }
    };
    let removal: Promise<void> | undefined;
    const remove = (): void => {
      removal ??= removeUntilEnded();
    };
    stop.addEventListener('abort', remove, { once: true });
    if (stop.aborted) remove();
    try {
      return await result;
    } finally {
      state.running = false;
      stop.removeEventListener('abort', remove);
      await removal;
    }
  }

  return {
    async clone(request) {
      // Ported from #514's `cloneCheckouts` (`d67be476d`), for one
      // repository and on a network of its own: #514's sat on Docker's
      // default bridge with the token. As the agent's uid, so the files are
      // the agent's to change; in a container, because a clone is a
      // stranger's repository going through git.
      //
      // The token goes through this process's environment, never argv or a
      // URL: in a URL git writes it into `.git/config`, which the agent
      // reads. Git's environment configuration is never written anywhere,
      // so the clone holds no trace of it. Shallow: nothing here needs a
      // company's history.
      const basic = Buffer.from(`x-access-token:${request.token}`).toString(
        'base64',
      );
      const clone = runDocker(
        dockerBinary,
        [
          ...runCommand(request.name),
          '--rm',
          ...unprivileged,
          '--network',
          request.network,
          '--cap-drop',
          'NET_RAW',
          ...IPV6_OFF,
          ...mount(request.workspaceDir, SIMULATION_PROJECT_FOLDER, false),
          ...CLONE_ENVIRONMENT.flatMap((name) => ['--env', name]),
          '--entrypoint',
          'bash',
          request.image,
          '-c',
          [
            'set -euo pipefail',
            `git clone --quiet --depth 1 --no-tags --single-branch --no-recurse-submodules --branch "\${AGENTRAIL_CLONE_REF-$ARGUS_CLONE_REF}" -- "\${AGENTRAIL_CLONE_URL-$ARGUS_CLONE_URL}" ${SIMULATION_PROJECT_FOLDER} >&2`,
            `git -C ${SIMULATION_PROJECT_FOLDER} rev-parse HEAD`,
          ].join('\n'),
        ],
        {
          observe,
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'http.extraHeader',
            GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
            GIT_TERMINAL_PROMPT: '0',
            GIT_LFS_SKIP_SMUDGE: '1',
            AGENTRAIL_CLONE_URL: request.url,
            AGENTRAIL_CLONE_REF: request.ref,
          },
        },
      );

      const cloned = await removeOnStop(clone, request);
      if (cloned.code === 0 && COMMIT.test(cloned.stdout)) {
        return { kind: 'cloned', commit: cloned.stdout };
      }
      if (cloned.code === null || cloned.code < 0) {
        return { kind: 'failed', dockerError: dockerWords(cloned) };
      }
      if (DOCKER_RUN_EXITS.has(cloned.code)) {
        return { kind: 'failed', dockerError: dockerWords(cloned) };
      }
      return cloned.code === 0
        ? {
            kind: 'failed',
            dockerError: `the clone printed no commit: ${cloned.stdout}`,
          }
        : { kind: 'refused', gitError: dockerWords(cloned) };
    },

    async collect(request) {
      // By its own file name, whose extension says how Node loads it.
      const collector = `/usr/local/lib/argus-setup-${basename(request.script)}`;
      const config = '/usr/local/lib/argus-setup-git-config';
      const collection = runDocker(
        dockerBinary,
        [
          ...runCommand(request.name),
          '--rm',
          ...unprivileged,
          // git needs nothing from outside to read and commit.
          '--network',
          'none',
          '--cap-drop',
          'ALL',
          ...mount(request.workspaceDir, SIMULATION_PROJECT_FOLDER, false),
          ...mount(request.collectDir, COLLECT_FOLDER, false),
          ...mount(request.script, collector, true),
          ...mount(request.config, config, true),
          '--entrypoint',
          'node',
          request.image,
          collector,
          ...request.argv,
          config,
        ],
        { observe },
      );
      const collected = await removeOnStop(collection, request);
      if (collected.code === 0) return { kind: 'collected' };
      if (collected.code !== null && COLLECT_REFUSALS.has(collected.code)) {
        return {
          kind: 'refused',
          exitCode: collected.code,
          words: collected.stderr,
        };
      }
      return { kind: 'failed', dockerError: dockerWords(collected) };
    },

    async emptyFolder(request) {
      const folder = '/run-folder';
      const emptied = await runDocker(
        dockerBinary,
        [
          ...runCommand(request.name),
          '--rm',
          '--pull',
          'never',
          '--network',
          'none',
          '--user',
          '0:0',
          '--security-opt',
          'no-new-privileges',
          '--read-only',
          '--cap-drop',
          'ALL',
          '--cap-add',
          'DAC_OVERRIDE',
          '--cap-add',
          'FOWNER',
          ...mount(request.folder, folder, false),
          '--entrypoint',
          '/bin/sh',
          request.image,
          '-ec',
          [
            // Some bind mounts enforce host permissions even for container root.
            '/usr/bin/find "$1" -xdev -mindepth 1 -type d ! -perm -0700 -exec /usr/bin/chmod u+rwx {} \\;',
            'exec /usr/bin/find "$1" -xdev -mindepth 1 -delete',
          ].join('\n'),
          'setup-cleanup',
          folder,
        ],
        { observe },
      );
      if (emptied.code !== 0) {
        throw new DockerCommandError(
          `emptying the setup folder failed: ${dockerWords(emptied)}`,
          request.name,
        );
      }
    },
  };
}

/** What the clone's container reads, passed by name only. */
const CLONE_ENVIRONMENT = [
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0',
  'GIT_TERMINAL_PROMPT',
  'GIT_LFS_SKIP_SMUDGE',
  'AGENTRAIL_CLONE_URL',
  'AGENTRAIL_CLONE_REF',
] as const;

/** Where the collector writes, inside its container. */
export const COLLECT_FOLDER = '/collect';
/** `collect-commits.ts`'s exits for the agent's history, not a fault. */
const COLLECT_REFUSALS = new Set([
  HISTORY_REWRITTEN,
  PAST_THE_BOUNDS,
  UNAVAILABLE_FILTER,
  UNUSABLE_CHECKOUT,
]);

/**
 * Removes containers this host started and never cleaned up.
 *
 * A container is Docker's child, not ours: kill the runner outright -- an OOM,
 * a power loss, a `kill -9` -- and the container keeps running, orphaned,
 * holding a credential, writing into a directory nothing will ever collect.
 * Nothing else will ever remove it, because the only process that knew about
 * it is gone.
 *
 * Every run container is named `argus-run-<execution>`, with `-proxy` or
 * `-browser` after that for the run's proxy and browser, and every run
 * network `argus-run-<execution>-network` or `-outside`; a connector
 * inspection's browser is `argus-inspect-<inspection>`, signed in to the
 * customer's server, on its network `argus-inspect-<inspection>-outside`.
 * Each carries its runner's {@link runnerOwner} as a label. The two together
 * are why the filter is safe: it matches only a container or network this
 * runner made -- never another runner's on the same Docker, whose work is
 * live. Containers go first: Docker refuses to remove a network a container
 * is still on.
 *
 * It runs at startup rather than continuously because that is the only moment
 * at which every container of this runner's is definitely not this process's
 * -- one process of a runner runs at a time.
 *
 * What it could not do comes back as problems, in Docker's words. A listing
 * that failed is not a host with no orphans, and a removal that failed is a
 * container still running.
 */
export async function sweepOrphanedContainers(
  dockerBinary: string,
  owner: string,
  scope?: string,
): Promise<{ removed: string[]; problems: DockerCommandError[] }> {
  // Docker ORs filters on the same key and ANDs filters on different keys:
  // either name, and this runner's label.
  const ours = [
    '--filter',
    'name=^argus-run-',
    '--filter',
    'name=^argus-inspect-',
    '--filter',
    `label=${OWNER_LABEL}=${owner}`,
    ...(scope === undefined
      ? []
      : ['--filter', `label=${SCOPE_LABEL}=${scope}`]),
  ];
  const containers = await sweep(
    dockerBinary,
    'container',
    ['ps', '--all', ...ours, '--format', '{{.Names}}'],
    (name) => ['rm', '--force', name],
  );
  const networks = await sweep(
    dockerBinary,
    'network',
    ['network', 'ls', ...ours, '--format', '{{.Name}}'],
    (name) => ['network', 'rm', name],
  );
  return {
    removed: [...containers.removed, ...networks.removed],
    problems: [...containers.problems, ...networks.problems],
  };
}

function scopeLabel(scope: string | undefined): string[] {
  return scope === undefined ? [] : ['--label', `${SCOPE_LABEL}=${scope}`];
}

interface Placement {
  readonly scope?: string | undefined;
  readonly slice?: string | undefined;
}

/** The labels every container and network this runner makes carries. */
function ownerLabels(owner: string, placement: Placement): string[] {
  return ['--label', `${OWNER_LABEL}=${owner}`, ...scopeLabel(placement.scope)];
}

/** `docker run` with a container's name, its labels and its slot's slice. */
function runCommandFor(
  owner: string,
  placement: Placement,
): (name?: string) => string[] {
  return (name) => [
    'run',
    ...(name === undefined ? [] : ['--name', name]),
    ...ownerLabels(owner, placement),
    ...(placement.slice === undefined
      ? []
      : [`--cgroup-parent=${placement.slice}`]),
  ];
}

async function sweep(
  dockerBinary: string,
  kind: 'container' | 'network',
  list: readonly string[],
  remove: (name: string) => readonly string[],
): Promise<{ removed: string[]; problems: DockerCommandError[] }> {
  const listed = await runDocker(dockerBinary, list);
  if (listed.code !== 0) {
    return {
      removed: [],
      problems: [
        new DockerCommandError(
          `listing orphaned ${kind}s failed: ${dockerWords(listed)}`,
          'argus-run-*, argus-inspect-*',
        ),
      ],
    };
  }

  const names = listed.stdout.split('\n').filter((line) => line.length > 0);
  const swept = await Promise.all(
    names.map(async (name) => ({
      name,
      result: await runDocker(dockerBinary, remove(name)),
    })),
  );
  return {
    removed: swept
      .filter(({ result }) => result.code === 0)
      .map(({ name }) => name),
    problems: swept
      .filter(({ result }) => result.code !== 0)
      .map(
        ({ name, result }) =>
          new DockerCommandError(
            `removing an orphaned ${kind} failed: ${dockerWords(result)}`,
            name,
          ),
      ),
  };
}

/**
 * One `docker` command, run to its end. Never rejects: a binary that is not on
 * PATH fails the spawn rather than the command, and is reported as words and a
 * non-zero code like every other refusal -- letting it escape would throw out
 * of the run and take every concurrent run with it.
 */
async function runDocker(
  dockerBinary: string,
  argv: readonly string[],
  options: {
    readonly observe?: Pick<ContainerObserver, 'command'>;
    /** Written to the command's stdin, which is otherwise empty. */
    readonly input?: string;
    /** Ends the command when the work it belongs to stops being ours. */
    readonly signal?: AbortSignal;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<DockerResult> {
  options.observe?.command(`${dockerBinary} ${argv.join(' ')}`);
  const child = spawn(dockerBinary, [...argv], {
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  // A command that exits before reading all of its input closes the pipe
  // under the write, which the stream raises as an error of its own. What
  // the command said about why it exited is the fact worth keeping; this is
  // kept beside it rather than left unhandled, which would end the process.
  child.stdin.on('error', (error: Error) => {
    stderr.push(Buffer.from(`writing to docker's stdin: ${error.message}\n`));
  });
  // Closed at once when there is nothing to write, so no command waits on it.
  child.stdin.end(options.input);
  child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
  try {
    const [code, signal] = (await once(child, 'close')) as [
      number | null,
      NodeJS.Signals | null,
    ];
    return {
      code,
      signal,
      stdout: Buffer.concat(stdout).toString('utf8').trim(),
      stderr: Buffer.concat(stderr).toString('utf8').trim(),
    };
  } catch (error: unknown) {
    return { code: -1, signal: null, stdout: '', stderr: describe(error) };
  }
}
