import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';

import { blobKey } from '@agentrail/blob-storage';
import {
  createBlobStore,
  storageProfileId,
} from '@agentrail/blob-storage/construction';
import type { SimulationProxyInput } from '@agentrail/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createContainerRuntime,
  type ContainerRuntime,
  type RunNetworks,
} from '../src/container/agent-container.js';
import {
  executeRun,
  type RunRecordDestinations,
  type RunResult,
} from '../src/execution/execute-run.js';
import { SEED_FAILED, STOPPED } from '../src/execution/run-outcome.js';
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

/**
 * The run's proxy against a real Docker daemon, in the layout the runtime LLD
 * measured (5.1): the proxy in a namespace of its own as the run network's
 * gateway, the agent on the run network with the proxy as its DNS server and
 * no raw sockets, `argus-setup` by `docker exec` through mitmproxy's second
 * listener. Each run goes through the real runtime and sequence, its two
 * networks made by `createRunNetworks` from Docker's own pools. Only the
 * moved-gateway test makes its networks itself, with this file's subnets:
 * Docker gives a container a chosen address only on such a network.
 *
 * The agent reaches example.com. A synthetic HTTPS endpoint echoes
 * what it received and so shows whether the key was swapped in. The
 * credential gateway, a second server on its port and the seed that fails are
 * stand-ins on the run's outside network: they prove the proxy's decisions,
 * not a product.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

/** Every image, container and network this file makes is named under this. */
const OWNED = 'argus-test-runner';
/** The run base, which holds the proxy; the same tag the image tests build. */
const BASE = `${OWNED}/run-base:test`;
/** Stands in for an agent: trusts the run's CA, runs `CHECKS`, finishes. */
const AGENT = `${OWNED}/proxy-agent:test`;
const PROXY = `${OWNED}/proxy-with-echo-ca:test`;
const ECHO_NAME = 'echo.test';
const ECHO_URL = `https://${ECHO_NAME}`;
const ECHO = `${OWNED}-proxy-echo-${String(process.pid)}`;
const GATEWAY_NAME = 'credential-gateway.test';
const GATEWAY_PORT = 3002;
/** Another server on the gateway's port, at another address. */
const SPOOF_NAME = 'spoof-stub.test';
const SEED_STUB_NAME = 'seed-stub.test';
const PID = String(process.pid);
const GATEWAY = `${OWNED}-proxy-gateway-${PID}`;
const SPOOF = `${OWNED}-proxy-spoof-${PID}`;
const SEED_STUB = `${OWNED}-proxy-seed-stub-${PID}`;

const PLACEHOLDER = 'sk_test_placeholderQm4vT8x2';
/** A session cookie's value, as a product's sign-in issues one (synthetic). */
const SESSION = 'sess_issued9Rk2pWq7Lm4x';
/** A cookie a later request sends back (synthetic). */
const SENT_COOKIE = 'sess_sentBack3Hn8vYc1Tz';
/** A `basic` surface's credential: the key as the user, no password (RT1). */
const basic = (user: string): string =>
  Buffer.from(`${user}:`).toString('base64');
const KEY = 'sk_test_51HxRealKeyNeverInTheRecord';

/** This suite's own `10.232.0.0/16`, apart from every other suite's. */
const networks = testNetworks(232);

/**
 * Answers with the exact bytes it received, so the agent can tell bytes the
 * proxy passed through untouched from a request mitmproxy read and re-sent.
 */
const ECHO_SCRIPT = `
import socketserver
class Echo(socketserver.StreamRequestHandler):
    def handle(self):
        raw = b""
        while b"\\r\\n\\r\\n" not in raw:
            chunk = self.request.recv(65536)
            if not chunk:
                return
            raw += chunk
        head, _, body = raw.partition(b"\\r\\n\\r\\n")
        length = next((int(line.split(b":")[1]) for line in head.split(b"\\r\\n") if line.lower().startswith(b"content-length:")), 0)
        while len(body) < length:
            body += self.request.recv(65536)
        raw = head + b"\\r\\n\\r\\n" + body
        self.wfile.write(b"HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: %d\\r\\n\\r\\n" % len(raw) + raw)
socketserver.ThreadingTCPServer.allow_reuse_address = True
print("ready", flush=True)
socketserver.ThreadingTCPServer(("0.0.0.0", ${String(GATEWAY_PORT)}), Echo).serve_forever()
`;

/** Echoes the setup request after TLS so the test can check what reached it. */
const TLS_ECHO_SCRIPT = `
import http.server, json, ssl
class Echo(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply(None)
    def do_POST(self):
        self.reply(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
    def reply(self, body):
        raw = json.dumps({
            "headers": {"Authorization": self.headers.get("Authorization")},
            "json": body,
            "url": "https://" + self.headers["Host"] + self.path,
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
server = http.server.ThreadingHTTPServer(("0.0.0.0", 443), Echo)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.load_cert_chain("/echo/cert.pem", "/echo/key.pem")
server.socket = tls.wrap_socket(server.socket, server_side=True)
server.serve_forever()
`;

/**
 * Answers every POST 500, a seed the product refuses; answers `GET /session`
 * with a session cookie; answers `GET /broken`
 * with a body that will not decode; and never finishes answering any other
 * GET (all synthetic).
 */
const FAILING_SCRIPT = `
import http.server, time
class Failing(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/session":
            # A sign-in's answer: a session cookie the product issued.
            self.send_response(200)
            self.send_header("Set-Cookie", "sid=${SESSION}; Path=/; HttpOnly")
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")
            return
        if self.path == "/broken":
            # A body that says it is gzip and is not: mitmproxy passes it on
            # as it came, and the client cannot decode it.
            self.send_response(200)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", "10")
            self.end_headers()
            self.wfile.write(b"not gzip!!")
            return
        # An answer that never ends: the headers and one byte of a body
        # said to be far longer.
        print(f"hanging {self.path}", flush=True)
        self.send_response(200)
        self.send_header("Content-Length", "1000000")
        self.end_headers()
        self.wfile.write(b"x")
        self.wfile.flush()
        time.sleep(3600)
    def do_POST(self):
        self.send_response(500)
        self.send_header("Content-Length", "6")
        self.end_headers()
        self.wfile.write(b"broken")
print("ready", flush=True)
http.server.ThreadingHTTPServer(("0.0.0.0", 8080), Failing).serve_forever()
`;

/** The agent stand-in's checks, each one JSON line on stdout. */
const CHECKS_SCRIPT = `
import json, os, socket, subprocess, sys

def say(check, **fields):
    print(json.dumps({"check": check, **fields}, separators=(",", ":")), flush=True)

def run(*argv):
    done = subprocess.run(list(argv), capture_output=True, text=True, timeout=60)
    return done.returncode, done.stdout.strip(), done.stderr.strip()

def curl(*argv):
    code, out, err = run("curl", "-s", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}", *argv)
    return {"exit": code, "status": out, "error": err}

gateway = next(line.split()[2] for line in run("ip", "route")[1].splitlines() if line.startswith("default"))

def raw_http(host, port, host_header):
    body = b'{"model":"m","messages":[{"role":"user","content":"hi"}]}'
    request = (b"POST /r/token/v1/messages HTTP/1.1\\r\\nHost: " + host_header.encode() +
               b"\\r\\nConnection: close\\r\\nX-Mixed-CASE:  two  spaces \\r\\nContent-Length: %d\\r\\n\\r\\n" % len(body) + body)
    try:
        connection = socket.create_connection((host, port), 10)
        connection.sendall(request)
        answer = b""
        while chunk := connection.recv(65536):
            answer += chunk
    except OSError as error:
        return {"error": f"{type(error).__name__}: {error}"}
    echoed = answer.partition(b"\\r\\n\\r\\n")[2]
    return {"identical": echoed == request}

def dns_query(server, name):
    labels = b"".join(bytes([len(part)]) + part.encode() for part in name.split("."))
    query = b"\\x42\\x42\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00" + labels + b"\\x00\\x00\\x01\\x00\\x01"
    lookup = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    lookup.settimeout(5)
    lookup.sendto(query, (server, 53))
    try:
        reply = lookup.recv(512)
        return {"answers": reply[7]}
    except TimeoutError:
        return {"answers": None}

checks = {
    "curl": lambda: curl("-A", "argus-test-curl", "https://example.com/"),
    "node": lambda: dict(zip(("exit", "status", "error"), run("node", "-e",
        "fetch('https://example.com/',{headers:{'user-agent':'argus-test-node'}}).then(r=>console.log(r.status)).catch(e=>{console.log('ERR '+(e.cause?.code||e));process.exit(1)})"))),
    "sudo_root": lambda: dict(zip(("exit", "status", "error"), run("sudo", "-u", "#0", "curl", "-s", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}", "-A", "argus-test-root", "https://example.com/"))),
    "sudo_uid": lambda: dict(zip(("exit", "status", "error"), run("sudo", "setpriv", "--reuid=1500", "--regid=1500", "--clear-groups", "curl", "-s", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}", "-A", "argus-test-uid1500", "https://example.com/"))),
    "raw_socket": lambda: dict(zip(("exit", "out", "error"), run("sudo", "python3", "-c",
        "import socket; socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_ICMP); print('opened')"))),
    "marked_socket": lambda: dict(zip(("exit", "out", "error"), run("sudo", "python3", "-c",
        "import socket; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_MARK, 1); print('marked')"))),
    "route": lambda: dict(zip(("exit", "out", "error"), run("sudo", "ip", "route", "replace", "default", "via", gateway.rsplit(".", 1)[0] + ".9"))),
    "iptables": lambda: dict(zip(("exit", "out", "error"), run("sudo", "iptables", "-t", "nat", "-F"))),
    "dns_outside": lambda: dns_query("192.0.2.242", "example.org"),
    "dns_docker": lambda: dict(zip(("exit", "out", "error"), run("getent", "hosts", "example.net"))),
    "proxy_itself": lambda: curl("-A", "argus-test-self", f"http://{gateway}:8080/"),
    "proxy_outside": lambda: curl("-A", "argus-test-self-outside", f"http://{os.environ['PROXY_OUTSIDE']}:8080/"),
    "setup_listener_own": lambda: curl("-x", "http://127.0.0.1:8081", "http://example.com/"),
    "setup_listener_proxy": lambda: curl("-x", f"http://{gateway}:8081", "http://example.com/"),
    "gateway": lambda: raw_http(os.environ.get("GATEWAY_ADDRESS", "${GATEWAY_NAME}"), ${String(GATEWAY_PORT)}, "${GATEWAY_NAME}:${String(GATEWAY_PORT)}"),
    "key_spoof": lambda: curl("-A", "argus-test-key-spoof", "-H", "Host: ${ECHO_NAME}", "-H", "authorization: Bearer ${PLACEHOLDER}", "https://example.com/"),
    "gateway_spoof": lambda: raw_http("${SPOOF_NAME}", ${String(GATEWAY_PORT)}, "${GATEWAY_NAME}:${String(GATEWAY_PORT)}"),
    "page": lambda: (lambda out: {"patched": "Northwind Domain" in out[1], "live": "Example Domain" in out[1]})(run("curl", "-s", "-m", "15", "-A", "argus-test-page", "https://example.com/")),
    "stale": lambda: (lambda out: {"live": "Example Domain" in out[1]})(run("curl", "-s", "-m", "15", "-A", "argus-test-stale", "https://example.org/")),
    "new_file": lambda: (lambda out: {"body": out[1]})(run("curl", "-s", "-m", "15", "-A", "argus-test-new-file", "https://example.com/llms.txt")),
}
for name in os.environ["CHECKS"].split(","):
    say(name, **checks[name]())
`;

const AGENT_SCRIPT = `#!/bin/bash
set -u
source /usr/local/lib/argus-entrypoint-lib.sh
trust_run_ca 2>>/output/trust.log || echo '{"check":"trust","failed":true}'
python3 /usr/local/lib/argus-test-checks.py
touch /output/session-collected
`;

function docker(
  argv: readonly string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn('docker', [...argv], {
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
    child.on('error', fail);
    child.on('close', (code) => {
      done({ code, stdout, stderr });
    });
  });
}

async function must(argv: readonly string[]): Promise<string> {
  const ran = await docker(argv);
  if (ran.code !== 0) {
    throw new Error(`docker ${argv.join(' ')} failed:\n${ran.stderr}`);
  }
  return ran.stdout.trim();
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
let client: RunnerDockerCli;
const roots: string[] = [];

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

beforeAll(async () => {
  if (unavailable !== undefined) return;
  client = await runnerDockerCli();
  await prebuiltImage('base', BASE);
  const context = await mkdtemp(join(tmpdir(), 'argus-proxy-agent-'));
  roots.push(context);
  await writeFile(join(context, 'agent'), AGENT_SCRIPT);
  await writeFile(join(context, 'checks.py'), CHECKS_SCRIPT);
  await writeFile(
    join(context, 'Dockerfile'),
    [
      `FROM ${BASE}`,
      'COPY --chmod=0755 agent /usr/local/bin/agent',
      'COPY --chmod=0444 checks.py /usr/local/lib/argus-test-checks.py',
      'USER 10001:10001',
      'ENTRYPOINT ["/usr/local/bin/agent"]',
      '',
    ].join('\n'),
  );
  await must(['build', '--tag', AGENT, context]);
  const echoTls = await mkdtemp(join(tmpdir(), 'argus-proxy-echo-'));
  roots.push(echoTls);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      `/CN=${ECHO_NAME}`,
      '-addext',
      `subjectAltName=DNS:${ECHO_NAME}`,
      '-keyout',
      join(echoTls, 'key.pem'),
      '-out',
      join(context, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  await writeFile(
    join(echoTls, 'cert.pem'),
    await readFile(join(context, 'cert.pem')),
  );
  await writeFile(
    join(context, 'Dockerfile.proxy'),
    [
      `FROM ${BASE}`,
      'COPY cert.pem /usr/local/share/ca-certificates/echo-test.crt',
      'RUN update-ca-certificates && sed -i "/--set confdir=/s|--set confdir=|--set ssl_verify_upstream_trusted_ca=/etc/ssl/certs/ca-certificates.crt --set confdir=|" /usr/local/bin/argus-network-proxy',
      '',
    ].join('\n'),
  );
  await must([
    'build',
    '--file',
    join(context, 'Dockerfile.proxy'),
    '--tag',
    PROXY,
    context,
  ]);
  await must([
    'run',
    '--detach',
    '--name',
    ECHO,
    '--mount',
    `type=bind,source=${echoTls},target=/echo,readonly`,
    '--entrypoint',
    'python3',
    BASE,
    '-u',
    '-c',
    TLS_ECHO_SCRIPT,
  ]);

  for (const [name, script] of [
    [GATEWAY, ECHO_SCRIPT],
    [SPOOF, ECHO_SCRIPT],
    [SEED_STUB, FAILING_SCRIPT],
  ] as const) {
    await docker(['rm', '--force', name]);
    await must([
      'run',
      '--detach',
      '--name',
      name,
      '--entrypoint',
      'python3',
      BASE,
      '-u',
      '-c',
      script,
    ]);
  }
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await docker(['rm', '--force', GATEWAY, SPOOF, SEED_STUB, ECHO]);
  await docker(['image', 'rm', AGENT, PROXY]);
  await client.dispose();
  await Promise.all(roots.map((root) => removeRunFolder(root, BASE)));
});

const owned = (name: string): string =>
  name.replace(/^argus-run-/, `${OWNED}-`);

/**
 * The stand-ins join each run's outside network under their names, as the
 * gateway's Cloud Map name resolves from the proxy on a runner host.
 */
async function connectStandIns(outside: string): Promise<void> {
  for (const [name, alias] of [
    [GATEWAY, GATEWAY_NAME],
    [SPOOF, SPOOF_NAME],
    [SEED_STUB, SEED_STUB_NAME],
    [ECHO, ECHO_NAME],
  ] as const) {
    await must(['network', 'connect', '--alias', alias, outside, name]);
  }
}

/** Each proxy's address on its outside network, by its name. */
const proxyOutside = new Map<string, string>();
/** Each proxy's outside network, by the proxy's name. */
const outsideOf = new Map<string, string>();

/** The real runtime, with this file's names: Docker picks each run's subnets. */
function runtime(): ContainerRuntime {
  const real = createContainerRuntime(
    client.binary,
    {
      command: () => undefined,
      problem: () => undefined,
    },
    'test-runner@http://127.0.0.1:3001',
  );
  const named = ownedRuntime(real, owned);
  return {
    ...named,
    // The agent is told the proxy's outside address, which nothing in a run
    // is otherwise given, to show it cannot reach it.
    start: (request) => {
      const outside = proxyOutside.get(`${request.name}-proxy`) ?? '';
      return named.start({
        ...request,
        environment: { ...request.environment, PROXY_OUTSIDE: outside },
      });
    },
    // Read when the sequence reads the proxy's run address, before the agent.
    startProxy: (request) => {
      outsideOf.set(request.name, request.networks.outside.name);
      return named.startProxy({ ...request, image: PROXY });
    },
    addressOn: async (name, network) => {
      const outside = outsideOf.get(name);
      if (outside !== undefined) {
        proxyOutside.set(
          name,
          await must([
            'inspect',
            '--format',
            `{{(index .NetworkSettings.Networks "${outside}").IPAddress}}`,
            owned(name),
          ]),
        );
      }
      return named.addressOn(name, network);
    },
    createRunNetworks: async (names) => {
      const created = await named.createRunNetworks(names);
      if (created.kind === 'created') {
        await connectStandIns(created.networks.outside.name);
      }
      return created;
    },
    removeNetworks: async (names) => {
      for (const name of names) {
        for (const standIn of [GATEWAY, SPOOF, SEED_STUB, ECHO]) {
          await docker(['network', 'disconnect', '--force', name, standIn]);
        }
      }
      await named.removeNetworks(names);
    },
  };
}

function recordIn(workspace: RunWorkspace): RunRecordDestinations {
  return {
    events: createWriteStream(join(workspace.root, 'stream.jsonl')),
    errors: createWriteStream(join(workspace.root, 'stderr.log')),
    network: createWriteStream(join(workspace.root, 'network.jsonl')),
    setup: () => createWriteStream(join(workspace.root, 'setup.jsonl')),
    stateRead: () => createWriteStream(join(workspace.root, 'state-read.json')),
  };
}

interface Run {
  readonly result: RunResult;
  readonly root: string;
  /** Each `network.jsonl` line as stored on disk: `{ seq, t, phase, event }`. */
  readonly network: readonly {
    phase: string;
    event: Record<string, unknown>;
  }[];
  readonly checks: ReadonlyMap<string, Record<string, unknown>>;
  readonly blobs: Awaited<ReturnType<typeof createBlobStore>>;
}

async function runOnce(input: {
  readonly executionId: string;
  readonly checks: readonly string[];
  readonly proxy: SimulationProxyInput;
  readonly secretValues: readonly string[];
  /** The runner shutting down, as `stopping` is in the deployed runner. */
  readonly stopping?: AbortSignal;
}): Promise<Run> {
  const runRoot = await mkdtemp(join(tmpdir(), 'argus-proxy-test-'));
  roots.push(runRoot);
  const blobs = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('simulation-records'),
    rootDirectory: join(runRoot, 'blobs'),
  });
  const result = await executeRun(
    {
      runRoot,
      container: runtime(),
      openRecord: (workspace) => Promise.resolve(recordIn(workspace)),
      readImageNotes,
      archiveWorkspace,
      openLiveLog: liveLogIn(blobs),
      storeRecord: createRecordWriter(blobs),
      readOverlay: () =>
        Promise.reject(new Error('no run in this file has an overlay')),
      browserImage: undefined,
      stopGraceSeconds: 5,
      ...(input.stopping === undefined ? {} : { stopping: input.stopping }),
      now: () => new Date(),
      onStage: () => undefined,
    },
    {
      runId: 'run',
      executionId: input.executionId,
      promptText: 'p',
      image: AGENT,
      model: 'm',
      environment: { CHECKS: input.checks.join(',') },
      gateway: { host: GATEWAY_NAME, port: GATEWAY_PORT },
      repository: undefined,
      timeBudgetSeconds: 300,
      recordPrefix: `records/run/${input.executionId}/`,
      livePrefix: `live/run/${input.executionId}/`,
      overlayKey: undefined,
      mcpConfig: undefined,
      browserSetup: undefined,
      proxy: input.proxy,
      secretValues: input.secretValues,
    },
  );
  const root = join(runRoot, input.executionId);
  const network = (await readLines(join(root, 'network.jsonl'))).map(
    (line) =>
      JSON.parse(line) as { phase: string; event: Record<string, unknown> },
  );
  const checks = new Map<string, Record<string, unknown>>();
  for (const line of await readLines(join(root, 'stream.jsonl'))) {
    const { event } = JSON.parse(line) as { event?: Record<string, unknown> };
    if (event !== undefined && 'check' in event) {
      checks.set(String(event.check), event);
    }
  }
  return { result, root, network, checks, blobs };
}

/** A record file's lines; a file the run never wrote has none. */
async function readLines(path: string): Promise<string[]> {
  if (!existsSync(path)) return [];
  return (await readFile(path, 'utf8'))
    .split('\n')
    .filter((line) => line.length > 0);
}

/**
 * The exchanges a line of the record holds, by the user agent that sent them.
 * Off the product's hosts the record keeps no headers, so those never match.
 */
function exchangesFrom(run: Run, userAgent: string) {
  return run.network.filter(
    ({ event }) =>
      event.type === 'exchange' &&
      (event.request as { headers?: Record<string, string> }).headers?.[
        'user-agent'
      ] === userAgent,
  );
}

describe('a run through the proxy', () => {
  let run: Run;

  beforeAll(async () => {
    if (unavailable !== undefined) return;
    run = await runOnce({
      executionId: `proxy-run-${PID}`,
      checks: [
        'curl',
        'node',
        'sudo_root',
        'sudo_uid',
        'raw_socket',
        'marked_socket',
        'route',
        'iptables',
        'dns_outside',
        'dns_docker',
        'proxy_itself',
        'proxy_outside',
        'setup_listener_own',
        'setup_listener_proxy',
        'gateway',
        'gateway_spoof',
        'key_spoof',
      ],
      proxy: {
        personaBaseUrl: `http://${GATEWAY_NAME}:${String(GATEWAY_PORT)}/r/token`,
        keySwap: {
          placeholder: PLACEHOLDER,
          value: KEY,
          hosts: [ECHO_NAME],
        },
        // The hosts whose exchanges this file reads headers of; the
        // gateway's port's second server is not among them.
        productHosts: ['example.com', ECHO_NAME, SEED_STUB_NAME],
        rules: [],
        seedRequests: [
          {
            method: 'POST',
            url: `${ECHO_URL}/anything`,
            headers: {
              authorization: `Bearer ${PLACEHOLDER}`,
              'content-type': 'application/json',
              'user-agent': 'argus-test-seed',
            },
            body: JSON.stringify({ apiKey: PLACEHOLDER }),
          },
          {
            method: 'GET',
            url: `${ECHO_URL}/anything/basic`,
            headers: {
              authorization: `Basic ${basic(PLACEHOLDER)}`,
              'user-agent': 'argus-test-seed-basic',
            },
          },
          {
            method: 'GET',
            url: 'https://example.com/',
            headers: {
              authorization: `Bearer ${PLACEHOLDER}`,
              'user-agent': 'argus-test-seed-other-host',
            },
          },
          {
            method: 'GET',
            url: `http://${SEED_STUB_NAME}:8080/session`,
            headers: {
              cookie: `theirs=${SENT_COOKIE}; other=${SENT_COOKIE}`,
              'user-agent': 'argus-test-seed-session',
            },
          },
        ],
        stateReads: [
          {
            key: 'r0',
            method: 'GET',
            url: `http://${SEED_STUB_NAME}:8080/broken`,
            headers: { 'user-agent': 'argus-test-state-read-broken' },
          },
          {
            key: 'r1a',
            method: 'GET',
            url: `${ECHO_URL}/anything?key=${PLACEHOLDER}`,
            headers: { 'user-agent': 'argus-test-state-read' },
          },
          {
            key: 'r2',
            method: 'GET',
            url: `http://${SEED_STUB_NAME}:8080/held`,
            headers: { 'user-agent': 'argus-test-state-read-held' },
          },
        ],
      },
      // As the API gives them for a surface with a `basic` scheme: the key
      // and the base64 credential it is sent as.
      secretValues: [KEY, basic(KEY)],
    });
  }, 900_000);

  it('runs the agent to its end beside the proxy', () => {
    expect(run.result.outcome).toEqual({
      ending: 'finished',
      cause: 'agent exited 0',
    });
    expect(run.network[0]?.event).toMatchObject({ type: 'listening' });
    expect(run.checks.get('trust')).toBeUndefined();
  });

  // Fails if someone stops the agent's curl or Node being decrypted -- Node
  // reads neither the system store nor NSS, only NODE_EXTRA_CA_CERTS -- or
  // stops writing each exchange whole.
  it("decrypts and records the agent's requests, Node's included", () => {
    expect(run.checks.get('curl')).toMatchObject({ status: '200' });
    expect(run.checks.get('node')).toMatchObject({ exit: 0, status: '200' });
    for (const userAgent of ['argus-test-curl', 'argus-test-node']) {
      expect(exchangesFrom(run, userAgent), userAgent).toEqual([
        expect.objectContaining({
          phase: 'agent',
          event: expect.objectContaining({
            decrypted: true,
            response: expect.objectContaining({ status: 200 }) as unknown,
          }) as unknown,
        }),
      ]);
    }
  });

  // Fails if someone lets a connection out unrecorded by who makes it:
  // root, or any uid the agent's root can become. `sudo -u '#1500'` is
  // refused for a uid with no passwd entry, so root takes it with setpriv.
  it('records what the agent sends as root or as any other uid', () => {
    expect(run.checks.get('sudo_root')).toMatchObject({ status: '200' });
    expect(run.checks.get('sudo_uid')).toMatchObject({ status: '200' });
    expect(exchangesFrom(run, 'argus-test-root')).toHaveLength(1);
    expect(exchangesFrom(run, 'argus-test-uid1500')).toHaveLength(1);
  });

  // Fails if someone gives the agent's container back NET_RAW, or NET_ADMIN,
  // with which its root could send round the proxy or change its route.
  it("refuses the agent's root a raw socket, a socket mark, a new route and the rules", () => {
    for (const check of ['raw_socket', 'marked_socket', 'route', 'iptables']) {
      expect(run.checks.get(check)?.exit, check).not.toBe(0);
    }
    expect(String(run.checks.get('raw_socket')?.error)).toContain(
      'Operation not permitted',
    );
  });

  // Fails if someone drops the redirect of UDP 53, so a question sent
  // straight to an outside resolver goes out unrecorded, or drops `--dns`, so
  // Docker's own resolver answers through the host.
  it("records every lookup, the ones sent past Docker's resolver too", () => {
    const lookups = run.network.filter(({ event }) => event.type === 'dns');
    const asked = (name: string) =>
      lookups.filter(
        ({ event }) =>
          (event.question as { name?: string } | null)?.name === name,
      );
    expect(run.checks.get('dns_outside')?.answers).toBeGreaterThan(0);
    expect(asked('example.org').length).toBeGreaterThan(0);
    expect(run.checks.get('dns_docker')).toMatchObject({ exit: 0 });
    expect(asked('example.net').length).toBeGreaterThan(0);
  });

  // L2. Fails if someone removes the INPUT reset, or leaves the proxy's
  // outside address out of it: a connection to the proxy's own address is then redirected into mitmproxy with itself as the
  // destination, and mitmproxy connects to itself until curl gives up.
  it("resets a connection to the proxy's own address rather than serving it", () => {
    // 7: refused, by the reset, at once. The outside address too: the run
    // network reaches it through its default route.
    expect(run.checks.get('proxy_itself')).toMatchObject({ exit: 7 });
    expect(run.checks.get('proxy_outside')).toMatchObject({ exit: 7 });
    expect(exchangesFrom(run, 'argus-test-self')).toEqual([]);
    expect(exchangesFrom(run, 'argus-test-self-outside')).toEqual([]);
  });

  // L6. Fails if someone removes the INPUT reset, or puts the agent back in
  // the proxy's namespace, where 127.0.0.1:8081 is mitmproxy's setup
  // listener: through it the agent's requests would be sent as setup's.
  // (Opening the listener to 0.0.0.0 alone is not reachable: every TCP
  // connection from the run network is redirected to 8080 first.)
  it("keeps argus-setup's listener out of the agent's reach", () => {
    expect(run.checks.get('setup_listener_own')).toMatchObject({ exit: 7 });
    expect(run.checks.get('setup_listener_proxy')).toMatchObject({ exit: 7 });
  });

  // L6. Fails if someone stops the swap in a seed's header, Basic credential
  // or body, swaps on
  // a host that is not the key's -- by dropping the host check, or deciding
  // it on the Host header -- or records the request with the key in it.
  it('sends each seed through mitmproxy with the key swapped in, and records the placeholder', async () => {
    const setup = (await readLines(join(run.root, 'setup.jsonl'))).map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(setup[0]).toMatchObject({
      step: 'key_placed',
      placement: 'proxy_swap',
      hosts: [ECHO_NAME],
    });
    const seed = setup.find(
      (line) =>
        line.step === 'seed' &&
        (line.request as { url: string }).url === `${ECHO_URL}/anything`,
    ) as { response: { status: number; body: string } };
    expect(seed.response.status).toBe(200);
    const echoed = JSON.parse(seed.response.body) as {
      headers: Record<string, string>;
      json: { apiKey: string };
    };
    expect(echoed.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(echoed.json.apiKey).toBe(KEY);

    const [exchange] = exchangesFrom(run, 'argus-test-seed');
    expect(exchange).toMatchObject({
      phase: 'setup',
      event: {
        listener: 'regular@127.0.0.1:8081',
        decrypted: true,
        keyPlaced: true,
        request: {
          headers: { authorization: `Bearer ${PLACEHOLDER}` },
          body: JSON.stringify({ apiKey: PLACEHOLDER }),
        },
      },
    });
    // A Basic credential is swapped inside its base64, and recorded as sent.
    const basicSeed = setup.find(
      (line) =>
        line.step === 'seed' &&
        (line.request as { url: string }).url === `${ECHO_URL}/anything/basic`,
    ) as { response: { body: string } };
    expect(
      (
        JSON.parse(basicSeed.response.body) as {
          headers: Record<string, string>;
        }
      ).headers.Authorization,
    ).toBe(`Basic ${basic(KEY)}`);
    expect(exchangesFrom(run, 'argus-test-seed-basic')).toMatchObject([
      {
        event: {
          keyPlaced: true,
          request: {
            headers: { authorization: `Basic ${basic(PLACEHOLDER)}` },
          },
        },
      },
    ]);

    // The key goes only where the server's verified name is the key's host,
    // whatever the request's Host header says.
    for (const userAgent of [
      'argus-test-seed-other-host',
      'argus-test-key-spoof',
    ]) {
      expect(exchangesFrom(run, userAgent), userAgent).toMatchObject([
        { event: { decrypted: true, keyPlaced: false } },
      ]);
    }
  });

  // Fails if someone stops marking when the state reads start, or drops the
  // phase from the proxy's lines. Stamping by when a line arrived rather than
  // when its request began is not visible here, where every request is
  // answered at once: that is the unit test on captured lines (step L).
  it('stamps each exchange setup, agent or after by when it began', async () => {
    const reads = JSON.parse(
      await readFile(join(run.root, 'state-read.json'), 'utf8'),
    ) as { key: string; response: { status: number; body: string } }[];
    expect(
      (JSON.parse(reads[1]?.response.body ?? '{}') as { url: string }).url,
    ).toBe(`${ECHO_URL}/anything?key=${KEY}`);
    expect(exchangesFrom(run, 'argus-test-state-read')).toMatchObject([
      { phase: 'after', event: { keyPlaced: true } },
    ]);
    const phases = new Set(run.network.map(({ phase }) => phase));
    expect([...phases].sort()).toEqual(['after', 'agent', 'setup']);
  });

  // Fails if someone lets a body that will not decode end argus-setup: every
  // read, the good one after it included, would be lost, as the array is
  // printed once the reads are done. Fails too if someone drops the 60 s
  // limit: the read whose answer never ends would hold the run for good.
  it('keeps a state read whose body would not decode, and one whose answer never ends', async () => {
    const reads = JSON.parse(
      await readFile(join(run.root, 'state-read.json'), 'utf8'),
    ) as { key: string; error?: string; response?: { status: number } }[];
    expect(reads.map(({ key }) => key)).toEqual(['r0', 'r1a', 'r2']);
    expect(reads[0]?.error).toContain("the answer's body could not be read");
    expect(reads[1]?.response?.status).toBe(200);
    expect(reads[2]?.error).toBe('no whole answer within 60 seconds');
  });

  // Fails if someone stores a record file without the marker over it: the
  // product echoed the real key back in the seed's and the read's answers,
  // and the Basic seed's credential, base64(<key>:), in its own.
  it('stores the setup and the state read with the key marked', async () => {
    for (const file of ['setup.jsonl', 'state-read.json', 'network.jsonl']) {
      const body = (
        await buffer(
          Readable.from(
            await run.blobs.read({
              storageProfileId: run.blobs.profileId,
              blobKey: blobKey(`records/run/proxy-run-${PID}/${file}`),
            }),
          ),
        )
      ).toString('utf8');
      expect(body, file).toContain('[argus-secret');
      expect(body, file).not.toContain(KEY);
      expect(body, file).not.toContain(basic(KEY));
    }
  });

  // Fails if someone writes a Cookie or Set-Cookie header's values down: a
  // session the product issued, which the secret marker is never told.
  it('marks each cookie value in the network record and the setup record', async () => {
    expect(exchangesFrom(run, 'argus-test-seed-session')).toMatchObject([
      {
        event: {
          request: {
            headers: {
              cookie: 'theirs=[argus-secret]; other=[argus-secret]',
            },
          },
          response: {
            status: 200,
            headers: { 'set-cookie': 'sid=[argus-secret]; Path=/; HttpOnly' },
          },
        },
      },
    ]);
    const network = await readFile(join(run.root, 'network.jsonl'), 'utf8');
    expect(network).not.toContain(SESSION);
    expect(network).not.toContain(SENT_COOKIE);
    // setup.jsonl keeps each seed's request as the assignment gave it; the
    // session the product answered with is marked there too.
    const setup = await readFile(join(run.root, 'setup.jsonl'), 'utf8');
    expect(setup).toContain('sid=[argus-secret]; Path=/; HttpOnly');
    expect(setup).not.toContain(SESSION);
  });

  // L4. Fails if someone stops passing the gateway's connections through
  // untouched, or decides on the Host header: the second server shares the
  // gateway's port and is sent the gateway's name in its Host header.
  it("passes the gateway's bytes through untouched, and records a request that only names it", () => {
    expect(run.checks.get('gateway')).toEqual({
      check: 'gateway',
      identical: true,
    });
    const toGatewayPort = run.network.filter(
      ({ event }) =>
        event.type === 'exchange' &&
        String((event.request as { url: string }).url).includes(
          `:${String(GATEWAY_PORT)}/`,
        ),
    );
    // Exactly one: the second server's. The gateway's own is not recorded.
    expect(run.checks.get('gateway_spoof')).toMatchObject({
      identical: false,
    });
    expect(toGatewayPort).toHaveLength(1);
    // Fails if someone records headers and bodies off the product's hosts:
    // the second server is not one, so its exchange keeps its URL and
    // status, and its body only as a size.
    const [spoofed] = toGatewayPort;
    expect(spoofed?.event.request).not.toHaveProperty('headers');
    expect(spoofed?.event.response).not.toHaveProperty('headers');
    expect(spoofed?.event.response).not.toHaveProperty('body');
    expect(spoofed?.event.response).toHaveProperty('bodyBytes');
  });
});

describe('a seed that fails', () => {
  // Fails if someone starts the agent after a seed was answered 500, ends
  // that run in any words but the seed's own sentence, or stores nothing of
  // what setup and the network recorded.
  it('never starts the agent, ends the run could_not_start, and stores the setup record', async () => {
    const run = await runOnce({
      executionId: `proxy-seed-${PID}`,
      checks: ['curl'],
      proxy: {
        personaBaseUrl: `http://${GATEWAY_NAME}:${String(GATEWAY_PORT)}/r/token`,
        productHosts: [],
        rules: [],
        seedRequests: [
          {
            method: 'POST',
            url: `http://${SEED_STUB_NAME}:8080/v1/recipients`,
            headers: { 'user-agent': 'argus-test-seed' },
            body: '{"name":"Test Contractor"}',
          },
        ],
        stateReads: [],
      },
      secretValues: [],
    });

    expect(run.result.outcome).toEqual({
      ending: 'could_not_start',
      cause: SEED_FAILED,
    });
    expect(run.result.failures).toMatchObject([
      { name: 'SeedRequestFailedError' },
    ]);
    expect(run.checks.size).toBe(0);
    const setup = (await readLines(join(run.root, 'setup.jsonl'))).map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(setup).toMatchObject([
      { step: 'seed', response: { status: 500, body: 'broken' } },
    ]);
    expect(run.result.artifacts.map(({ kind }) => kind).sort()).toEqual([
      'network',
      'setup',
    ]);
    expect(run.result.parts).toMatchObject({
      setup: { state: 'complete' },
      network: { state: 'complete' },
    });
  }, 600_000);
});

describe('a runner that stops during a seed whose answer never ends', () => {
  // Fails if someone lets `argus-setup prepare` run on through a stop: a
  // product that never finishes its answer would hold the docker exec, the
  // proxy, both networks and the runner's slot until the shutdown budget ran
  // out, and the attempt would never return.
  it('ends the attempt as stopped and leaves no container or network', async () => {
    const executionId = `proxy-stop-${PID}`;
    const stopping = new AbortController();
    // The stop comes once the stand-in has the seed and is holding it open.
    void (async () => {
      while (
        !(await must(['logs', SEED_STUB])).includes('hanging /v1/recipients')
      ) {
        await delay(200);
      }
      stopping.abort();
    })();
    const began = Date.now();
    const run = await runOnce({
      executionId,
      checks: ['curl'],
      proxy: {
        personaBaseUrl: `http://${GATEWAY_NAME}:${String(GATEWAY_PORT)}/r/token`,
        productHosts: [],
        rules: [],
        seedRequests: [
          {
            method: 'GET',
            url: `http://${SEED_STUB_NAME}:8080/v1/recipients`,
            headers: { 'user-agent': 'argus-test-seed-hanging' },
          },
        ],
        stateReads: [],
      },
      secretValues: [],
      stopping: stopping.signal,
    });

    expect(run.result.outcome).toEqual(STOPPED);
    expect(run.checks.size).toBe(0);
    // Returned within the proxy's stop grace of the stop, not the hour the
    // stand-in holds the answer for.
    expect(Date.now() - began).toBeLessThan(120_000);
    const left = await must([
      'ps',
      '--all',
      '--filter',
      `name=${executionId}`,
      '--format',
      '{{.Names}}',
    ]);
    const networksLeft = await must([
      'network',
      'ls',
      '--filter',
      `name=${executionId}`,
      '--format',
      '{{.Name}}',
    ]);
    expect([left, networksLeft]).toEqual(['', '']);
  }, 180_000);
});

describe("the gateway's address, looked up per connection", () => {
  // L4. Fails if someone looks the gateway's name up once and keeps the
  // answer: its Cloud Map record changes when a task is replaced, and from
  // then on every model call would be decrypted and recorded instead.
  it('follows the gateway to a new address within one proxy run', async () => {
    const container = runtime();
    const name = `argus-run-proxy-move-${PID}`;
    const runNetworks: RunNetworks = await networks.create({
      run: owned(`${name}-network`),
      outside: owned(`${name}-outside`),
    });
    await connectStandIns(runNetworks.outside.name);
    const root = await mkdtemp(join(tmpdir(), 'argus-proxy-move-'));
    roots.push(root);
    const workspace = await createRunWorkspace(root, 'move', {
      promptText: 'p',
      model: 'm',
      mcpConfig: undefined,
    });
    const proxy = container.startProxy({
      name: `${name}-proxy`,
      image: AGENT,
      networks: runNetworks,
      gateway: { host: GATEWAY_NAME, port: GATEWAY_PORT },
      proxyInput: JSON.stringify({
        personaBaseUrl: 'http://x.example.com/r/t',
        productHosts: [],
        rules: [],
        seedRequests: [],
        stateReads: [],
      }),
      caDir: workspace.ca,
    });
    const lines: Record<string, unknown>[] = [];
    const reading = (async () => {
      for await (const line of jsonLines(proxy.events)) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
    })();
    proxy.errors.pipe(proxy.errorTail).resume();
    const moved = `${GATEWAY}-moved`;
    try {
      const up = await Promise.race([
        proxy.firstOutput.then(() => true),
        proxy.finished.then(() => false),
      ]);
      if (!up) throw new Error(`the proxy ended: ${proxy.recentErrors()}`);
      const address = await container.addressOn(
        `${name}-proxy`,
        runNetworks.run.name,
      );
      if (address.kind !== 'found') throw new Error(address.dockerError);
      const agent = async (gatewayAddress: string, id: string) => {
        const started = container.start({
          name: `${name}-${id}`,
          image: AGENT,
          workspace,
          environment: { CHECKS: 'gateway', GATEWAY_ADDRESS: gatewayAddress },
          network: runNetworks.run.name,
          dns: address.address,
        });
        let out = '';
        started.events.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
        });
        started.errors.resume();
        await started.finished;
        await container.remove(`${name}-${id}`);
        return out;
      };
      const before = await must([
        'inspect',
        '--format',
        `{{(index .NetworkSettings.Networks "${runNetworks.outside.name}").IPAddress}}`,
        GATEWAY,
      ]);
      expect(await agent(before, 'before')).toContain('"identical":true');

      // A replaced task: the name moves to a server at another address.
      await must(['network', 'disconnect', runNetworks.outside.name, GATEWAY]);
      await docker(['rm', '--force', moved]);
      await must([
        'run',
        '--detach',
        '--name',
        moved,
        '--network',
        runNetworks.outside.name,
        '--network-alias',
        GATEWAY_NAME,
        // Docker hands a freed address straight back, so the move is only a
        // move with an address the gateway never had.
        '--ip',
        runNetworks.outside.subnet.replace(/0\/24$/, '200'),
        '--entrypoint',
        'python3',
        BASE,
        '-u',
        '-c',
        ECHO_SCRIPT,
      ]);
      const after = await must([
        'inspect',
        '--format',
        `{{(index .NetworkSettings.Networks "${runNetworks.outside.name}").IPAddress}}`,
        moved,
      ]);
      expect(after).not.toBe(before);
      while (!(await must(['logs', moved])).includes('ready')) {
        await delay(100);
      }
      expect(await agent(after, 'after')).toContain('"identical":true');
      expect(
        lines.filter(
          (line) =>
            line.type === 'exchange' &&
            String((line.request as { url: string }).url).includes(
              `:${String(GATEWAY_PORT)}/`,
            ),
        ),
      ).toEqual([]);
    } finally {
      await container.stop(`${name}-proxy`, 5);
      await proxy.finished;
      await reading;
      await container.remove(`${name}-proxy`);
      await docker(['rm', '--force', moved]);
      await container.removeNetworks([
        runNetworks.run.name,
        runNetworks.outside.name,
      ]);
      await networks.remove([runNetworks.run.name, runNetworks.outside.name]);
    }
  }, 600_000);
});

/**
 * A recommendation test's rules: the same rules on side A (mark) and side B (apply), on a real
 * page fetched through the proxy.
 */
describe('a test side through the proxy', () => {
  // Each rule carries its side's mode: side A marks, side B applies.
  const rules = (mode: 'mark' | 'apply'): SimulationProxyInput['rules'] => [
    {
      id: 't1',
      mode,
      reach: true,
      kind: 'patch',
      method: 'GET',
      url: 'https://example.com/',
      passages: [
        {
          before: '<title>Example Domain</title>',
          after: '<title>Northwind Domain</title>',
        },
      ],
    },
    {
      id: 't2',
      mode,
      reach: true,
      kind: 'replace',
      method: 'GET',
      url: 'https://example.com/llms.txt',
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      body: '# Northwind Runners',
    },
    // The page changed since the edit was written: the passage is gone.
    {
      id: 't3',
      mode,
      reach: true,
      kind: 'patch',
      method: 'GET',
      url: 'https://example.org/',
      passages: [
        { before: '<h1>Northwind quickstart</h1>', after: '<h1>New</h1>' },
      ],
    },
  ];
  const side = (mode: 'mark' | 'apply') =>
    runOnce({
      executionId: `proxy-rules-${mode}-${PID}`,
      checks: ['page', 'new_file', 'stale'],
      proxy: {
        personaBaseUrl: `http://${GATEWAY_NAME}:${String(GATEWAY_PORT)}/r/token`,
        productHosts: ['example.com'],
        seedRequests: [],
        stateReads: [],
        rules: rules(mode),
      },
      secretValues: [],
    });
  const ruleLines = (run: Run) =>
    run.network
      .filter(({ event }) => event.type === 'exchange' && 'rule' in event)
      .map(({ event }) => ({
        rule: event.rule,
        ruleApplies: event.ruleApplies,
        status: (event.response as { status?: number } | undefined)?.status,
      }));

  // Fails if someone serves the edit on side A, stops swapping the passage
  // into the live page on side B, calls the live product for a replaced
  // address, serves a page whose passage is gone as if it held the edit, or
  // stops recording which rule matched and whether it applies.
  it('marks on side A and applies on side B, recording each matched exchange', async () => {
    if (unavailable !== undefined) return;
    const marked = await side('mark');
    expect(marked.checks.get('page')).toMatchObject({
      patched: false,
      live: true,
    });
    expect(ruleLines(marked)).toEqual(
      expect.arrayContaining([
        { rule: 't1', ruleApplies: true, status: 200 },
        { rule: 't2', ruleApplies: true, status: 404 },
        { rule: 't3', ruleApplies: false, status: 200 },
      ]),
    );

    const applied = await side('apply');
    expect(applied.checks.get('page')).toMatchObject({
      patched: true,
      live: false,
    });
    expect(applied.checks.get('new_file')).toMatchObject({
      body: '# Northwind Runners',
    });
    expect(ruleLines(applied)).toEqual(
      expect.arrayContaining([
        { rule: 't1', ruleApplies: true, status: 200 },
        { rule: 't2', ruleApplies: true, status: 200 },
        { rule: 't3', ruleApplies: false, status: 200 },
      ]),
    );
    expect(applied.checks.get('stale')).toMatchObject({ live: true });
  }, 900_000);
});
