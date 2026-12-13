import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonLines } from '@agentrail/contracts/json-lines';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createContainerRuntime,
  type ContainerRuntime,
  type RunNetworks,
} from '../src/container/agent-container.js';
import { createRunWorkspace } from '../src/execution/run-workspace.js';
import { removeRunFolder } from './support/run-folders.js';
import { prebuiltImage } from './support/prebuilt-image.js';
import { testNetworks } from './support/test-networks.js';

/**
 * An SDK setup's run proxy (`network-proxy.sh` and `network-proxy/addon.py`
 * in setup mode) against a real Docker daemon, in the layout a setup runs
 * in: the proxy as the run network's gateway, and an agent on the run
 * network as the agent's uid with no-new-privileges, IPv6 off and no raw
 * sockets, both started by the real runtime.
 *
 * This is #514's limited-run suite (`test/network-proxy.integration.test.ts`
 * at `d67be476d`, "a limited run against a real daemon"), its proxy since
 * replaced by main's mitmproxy, ported to that proxy, plus what main's proxy
 * makes new: the gateway in plain HTTP through its load balancer's subnets
 * alone, the gateway's name answered only inside them, the forwarding a
 * setup turns off, the proxy's own output, and that the agent still trusts
 * the proxy's CA without sudo. The allowed name is `example.com`, which main's
 * proxy suite already reaches; the gateway, its task's direct address and
 * another server are stand-ins on the outside network.
 *
 * A daemon the probe cannot reach skips
 * with a `DOCKER_UNAVAILABLE:` reason, and fails under `CI=true`.
 */

const OWNED = 'argus-test-runner';
const BASE = `${OWNED}/run-base:test`;
const AGENT = `${OWNED}/setup-proxy-agent:test`;
const PID = String(process.pid);
const GATEWAY_NAME = 'credential-gateway.test';
const GATEWAY_PORT = 3002;
/** The gateway's load balancer: in the subnets the proxy is given. */
const ALB = `${OWNED}-setup-alb-${PID}`;
/** The gateway task's direct address, under the same name: outside them. */
const TASK = `${OWNED}-setup-task-${PID}`;
/** Another server: answers UDP, and listens on nothing else. */
const OTHER = `${OWNED}-setup-other-${PID}`;
const LISTED = 'example.com';
/** Listed, and never resolvable. */
const UNRESOLVED = 'unresolved.invalid';
/** What the proxy answers a request it refuses with (`addon.py`). */
const REFUSED = 'refused by the setup allowlist';

/** This suite's own `10.234.0.0/16`, apart from every other suite's. */
const networks = testNetworks(234);
const ALB_ADDRESS = '10.234.1.10';
const TASK_ADDRESS = '10.234.1.11';
const OTHER_ADDRESS = '10.234.1.12';

/** Answers with the exact bytes it received. */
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
        self.wfile.write(b"HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: %d\\r\\n\\r\\n" % len(raw) + raw)
socketserver.ThreadingTCPServer.allow_reuse_address = True
print("ready", flush=True)
socketserver.ThreadingTCPServer(("0.0.0.0", ${String(GATEWAY_PORT)}), Echo).serve_forever()
`;

/** Echoes UDP on 9999, which a forwarded packet would reach. */
const UDP_SCRIPT = `
import socket
server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
server.bind(("0.0.0.0", 9999))
print("ready", flush=True)
while True:
    data, sender = server.recvfrom(512)
    server.sendto(data, sender)
`;

/** The agent stand-in's checks, each one JSON line on stdout. */
const CHECKS_SCRIPT = `
import json, os, socket, struct, subprocess

def say(check, **fields):
    print(json.dumps({"check": check, **fields}, separators=(",", ":")), flush=True)

def run(*argv):
    done = subprocess.run(list(argv), capture_output=True, text=True, timeout=60)
    return {"exit": done.returncode, "out": done.stdout.strip(), "error": done.stderr.strip()}

def curl(*argv):
    done = run("curl", "-s", "-m", "15", "-o", "/dev/null", "-w", "%{http_code}", *argv)
    return {"exit": done["exit"], "status": done["out"]}

def answered(*argv):
    done = run("curl", "-s", "-m", "15", *argv)
    return {"exit": done["exit"], "body": done["out"]}

dns_server = next(line.split()[1] for line in open("/etc/resolv.conf") if line.startswith("nameserver"))
gateway = next(line.split()[2] for line in run("ip", "route")["out"].splitlines() if line.startswith("default"))

def raw_http(host, port):
    request = b"POST /r/token/v1/messages HTTP/1.1\\r\\nHost: ${GATEWAY_NAME}:${String(GATEWAY_PORT)}\\r\\nConnection: close\\r\\nContent-Length: 2\\r\\n\\r\\nhi"
    try:
        connection = socket.create_connection((host, port), 10)
        connection.sendall(request)
        answer = b""
        while chunk := connection.recv(65536):
            answer += chunk
    except OSError as error:
        return {"error": type(error).__name__}
    body = answer.partition(b"\\r\\n\\r\\n")[2]
    return {"identical": body == request, "body": body.decode("latin-1")}

def dns_query(name, questions=1, destination=None):
    labels = b"".join(bytes([len(part)]) + part.encode() for part in name.split("."))
    question = labels + b"\\x00\\x00\\x01\\x00\\x01"
    query = b"\\x42\\x42\\x01\\x00" + struct.pack("!H", questions) + b"\\x00\\x00\\x00\\x00\\x00\\x00" + question * questions
    lookup = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    lookup.settimeout(5)
    lookup.sendto(query, (destination or gateway, 53))
    try:
        reply = lookup.recv(512)
    except TimeoutError:
        return {"rcode": None}
    return {"rcode": reply[3] & 0x0F, "answers": struct.unpack("!H", reply[6:8])[0]}

def resolved(name):
    done = run("getent", "ahostsv4", name)
    return sorted({line.split()[0] for line in done["out"].splitlines()})

def udp():
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sender.settimeout(3)
    sender.sendto(b"out", (os.environ["OTHER_ADDRESS"], 9999))
    try:
        sender.recv(512)
        return {"answer": "echoed"}
    except TimeoutError:
        return {"answer": None}

def plain_tcp(host, port):
    try:
        connection = socket.create_connection((host, port), 10)
        connection.sendall(b"SSH-2.0-out\\r\\n")
        return {"answer": connection.recv(512).decode("latin-1")}
    except OSError as error:
        return {"error": type(error).__name__}

pinned = resolved("${LISTED}")

def tls_request(server_name):
    request = "GET / HTTP/1.1\\r\\nHost: ${LISTED}\\r\\nConnection: close\\r\\n\\r\\n"
    done = subprocess.run(
        ["openssl", "s_client", "-connect", pinned[0] + ":443", "-servername", server_name, "-quiet"],
        input=request, capture_output=True, text=True, timeout=15,
    )
    return {"out": done.stdout}

checks = {
    "listed_curl": lambda: curl("https://${LISTED}/"),
    "listed_node": lambda: run("node", "-e",
        "fetch('https://${LISTED}/').then(r=>console.log(r.status)).catch(e=>{console.log('ERR '+(e.cause?.code||e));process.exit(1)})"),
    "listed_dns": lambda: {"addresses": pinned},
    "forged": lambda: curl("--resolve", "${LISTED}:443:" + os.environ["OTHER_ADDRESS"], "https://${LISTED}/"),
    "unlisted": lambda: curl("https://example.org/"),
    "unlisted_at_listed_address": lambda: curl("--resolve", "example.org:443:" + pinned[0], "https://example.org/"),
    "fronted": lambda: answered("-H", "Host: example.org", "https://${LISTED}/"),
    "plain": lambda: answered("http://${LISTED}/"),
    "metadata": lambda: answered("http://169.254.169.254/latest/meta-data/"),
    "private_tcp": lambda: plain_tcp(os.environ["OTHER_ADDRESS"], 22),
    "unresolved": lambda: curl("--resolve", "${UNRESOLVED}:443:" + os.environ["OTHER_ADDRESS"], "https://${UNRESOLVED}/"),
    "no_sni": lambda: answered("https://" + pinned[0] + "/"),
    "colon_sni": lambda: tls_request("${LISTED}:443"),
    "bad_host_port": lambda: answered("--http1.1", "-H", "Host: ${LISTED}:invalid", "https://${LISTED}/"),
    "listed_wrong_port": lambda: curl("https://${LISTED}:8443/"),
    "gateway_wrong_port": lambda: answered("https://${ALB_ADDRESS}:443/"),
    "dns_colon": lambda: dns_query("${LISTED}:443"),
    "external_dns": lambda: dns_query("example.invalid", destination=os.environ["OTHER_ADDRESS"]),
    "gateway": lambda: raw_http("${ALB_ADDRESS}", ${String(GATEWAY_PORT)}),
    "gateway_by_name": lambda: raw_http("${GATEWAY_NAME}", ${String(GATEWAY_PORT)}),
    "gateway_dns": lambda: {"addresses": resolved("${GATEWAY_NAME}")},
    "task": lambda: raw_http("${TASK_ADDRESS}", ${String(GATEWAY_PORT)}),
    "udp": udp,
    "dns_unlisted": lambda: dns_query("carried.out.in.a.name.invalid"),
    "dns_prefix": lambda: dns_query("${LISTED}.carried.invalid"),
    "dns_two_questions": lambda: dns_query("${LISTED}", 2),
    "dns_listed": lambda: dns_query("${LISTED}"),
    "sudo": lambda: run("sudo", "-n", "true"),
    "uid": lambda: run("id", "-u"),
    "ipv6": lambda: run("cat", "/proc/sys/net/ipv6/conf/all/disable_ipv6"),
    "rejects_ca": lambda: curl("--cacert", "/etc/ssl/certs/ca-certificates.crt", "https://${LISTED}/"),
    "still_requires_ca": lambda: curl("--cacert", "/etc/ssl/certs/ca-certificates.crt", "https://${LISTED}/"),
}
for name, check in checks.items():
    say(name, **check())
`;

const AGENT_SCRIPT = `#!/bin/bash
set -u
source /usr/local/lib/argus-entrypoint-lib.sh
trust_run_ca 2>>/output/trust.log || echo '{"check":"trust","failed":true}'
PYTHONDONTWRITEBYTECODE=1 python3 /usr/local/lib/argus-test-checks.py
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
const roots: string[] = [];

beforeEach((context) => {
  if (unavailable === undefined) return;
  if (process.env.CI === 'true') {
    throw new Error(`DOCKER_UNAVAILABLE: ${unavailable}`);
  }
  context.skip(`DOCKER_UNAVAILABLE: ${unavailable}`);
});

let runtime: ContainerRuntime;
let made: RunNetworks;
const PROXY = `${OWNED}-setup-proxy-${PID}`;
const AGENT_NAME = `${OWNED}-setup-agent-${PID}`;
/** Each proxy line, as it printed it. */
const proxyLines: Record<string, unknown>[] = [];
let readProxyEvents: Promise<void> | undefined;
const checks = new Map<string, Record<string, unknown>>();

async function waitForReady(name: string): Promise<void> {
  for (let waited = 0; waited < 100; waited += 1) {
    if ((await docker(['logs', name])).stdout.includes('ready')) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${name} never said it was ready`);
}

beforeAll(async () => {
  if (unavailable !== undefined) return;
  await prebuiltImage('base', BASE);
  const context = await mkdtemp(join(tmpdir(), 'argus-setup-proxy-agent-'));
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

  made = await networks.create({
    run: `${OWNED}-setup-run-${PID}`,
    outside: `${OWNED}-setup-outside-${PID}`,
  });
  for (const [name, script, address] of [
    [ALB, ECHO_SCRIPT, ALB_ADDRESS],
    [TASK, ECHO_SCRIPT, TASK_ADDRESS],
    [OTHER, UDP_SCRIPT, OTHER_ADDRESS],
  ] as const) {
    await docker(['rm', '--force', name]);
    await must([
      'run',
      '--detach',
      '--name',
      name,
      '--network',
      made.outside.name,
      '--ip',
      address,
      ...(name === OTHER ? [] : ['--network-alias', GATEWAY_NAME]),
      '--entrypoint',
      'python3',
      BASE,
      '-u',
      '-c',
      script,
    ]);
    await waitForReady(name);
  }

  runtime = createContainerRuntime(
    'docker',
    { command: () => undefined, problem: () => undefined },
    'test-runner@http://127.0.0.1:3001',
    [],
    `${ALB_ADDRESS}/32`,
  );
  const root = await mkdtemp(join(tmpdir(), 'argus-setup-proxy-'));
  roots.push(root);
  const workspace = await createRunWorkspace(root, 'attempt', {
    promptText: 'p',
    model: 'm',
    mcpConfig: undefined,
  });
  const proxy = runtime.startProxy({
    name: PROXY,
    image: AGENT,
    networks: made,
    gateway: { host: GATEWAY_NAME, port: GATEWAY_PORT },
    proxyInput: '{}',
    caDir: workspace.ca,
    setup: { allowedHosts: [LISTED, UNRESOLVED] },
  });
  proxy.errors.resume();
  const listening = Promise.withResolvers<void>();
  readProxyEvents = (async () => {
    for await (const line of jsonLines(proxy.events)) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      proxyLines.push(parsed);
      if (parsed.type === 'listening') listening.resolve();
    }
    listening.reject(new Error(`the proxy ended: ${proxy.recentErrors()}`));
  })();
  await Promise.race([listening.promise, readProxyEvents]);
  const dns = await runtime.addressOn(PROXY, made.run.name);
  if (dns.kind === 'failed') throw new Error(dns.dockerError);

  const agent = runtime.start({
    name: AGENT_NAME,
    image: AGENT,
    workspace,
    environment: { OTHER_ADDRESS },
    network: made.run.name,
    dns: dns.address,
    setup: { noNewPrivileges: true },
  });
  agent.errors.resume();
  const lines = jsonLines(agent.events);
  for await (const line of lines) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    checks.set(String(parsed.check), parsed);
  }
  await agent.finished;
}, 900_000);

afterAll(async () => {
  if (unavailable !== undefined) return;
  await docker(['rm', '--force', AGENT_NAME, PROXY, ALB, TASK, OTHER]);
  await networks.remove([made.run.name, made.outside.name]);
  await readProxyEvents;
  await docker(['image', 'rm', AGENT]);
  await Promise.all(roots.map((root) => removeRunFolder(root, BASE)));
});

describe('an SDK setup through its proxy', () => {
  // Fails if someone gives the agent back `sudo` by dropping
  // no-new-privileges, or reverts `trust_run_ca` to the system store, which
  // only `sudo` can write: the agent would then start trusting nothing.
  it('runs the agent as its uid with no way to gain a privilege, and it still trusts the proxy', () => {
    expect(checks.get('trust')).toBeUndefined();
    expect(checks.get('uid')).toMatchObject({ out: '10001' });
    expect(checks.get('sudo')?.exit).not.toBe(0);
    expect(String(checks.get('sudo')?.error)).toContain('no new privileges');
  });

  // Fails if someone drops the pinned addresses' OUTPUT rule, the TLS
  // allowlist's pass for a listed name, or the DNS answer for it.
  it('reaches a listed name over TLS, Node and curl alike, and answers its lookup', () => {
    expect(checks.get('listed_curl')).toMatchObject({ status: '200' });
    expect(checks.get('listed_node')).toMatchObject({ exit: 0, out: '200' });
    expect(checks.get('listed_dns')?.addresses).not.toEqual([]);
    expect(checks.get('dns_listed')).toMatchObject({ rcode: 0 });
  });

  // Fails if someone stops sending a listed name to its pinned address, so a
  // hello naming a listed name reaches whatever address the agent chose.
  it('sends a listed name to where it was resolved, wherever the agent aimed it', () => {
    expect(checks.get('forged')).toMatchObject({ status: '200' });
  });

  // Fails if someone lets an unlisted server name through, or a listed one
  // carry a request for another site (domain fronting).
  it('refuses a name that is not listed, even at a listed address, and a Host that is not the hello’s', () => {
    expect(checks.get('unlisted')?.status).not.toBe('200');
    expect(checks.get('unlisted_at_listed_address')?.status).not.toBe('200');
    // The proxy's own answer: the listed site may refuse a foreign Host too.
    expect(checks.get('fronted')).toMatchObject({ body: REFUSED });
    expect(proxyLines).toContainEqual(
      expect.objectContaining({
        type: 'refused',
        serverName: 'example.org',
        reason: "not on this run's network allowlist",
      }),
    );
  });

  // One plain connection can ask a shared server for any site, and a private
  // or link-local address is not a listed name's.
  it('refuses plain HTTP to a listed name, the metadata address and any other TCP', () => {
    expect(checks.get('plain')).toMatchObject({ body: REFUSED });
    expect(checks.get('metadata')).toMatchObject({ body: REFUSED });
    expect(checks.get('private_tcp')?.answer ?? '').toBe('');
    expect(proxyLines).toContainEqual(
      expect.objectContaining({
        type: 'refused',
        server: `${OTHER_ADDRESS}:22`,
        reason: 'not a TLS connection, which alone says where it is going',
      }),
    );
  });

  // Fails if someone drops the gateway's plain-HTTP passthrough, filters its
  // name's answers wrongly, or keeps the lookup that passes the gateway
  // task's direct address through.
  it('passes the gateway through its load balancer alone, by address and by name', () => {
    expect(checks.get('gateway')).toEqual(
      expect.objectContaining({ identical: true }),
    );
    expect(checks.get('gateway_by_name')).toEqual(
      expect.objectContaining({ identical: true }),
    );
    expect(checks.get('gateway_dns')?.addresses).toEqual([ALB_ADDRESS]);
    expect(checks.get('task')?.identical).not.toBe(true);
    // Refused by the proxy itself, as plain HTTP: never passed through as
    // the gateway's raw bytes, which the task's direct address would be if
    // its name's lookup were still taken.
    expect(checks.get('task')).toMatchObject({ body: REFUSED });
  });

  // Fails if someone puts back the FORWARD accept a simulation's proxy has.
  it('forwards nothing: UDP the proxy does not answer goes nowhere', () => {
    expect(checks.get('udp')).toEqual(
      expect.objectContaining({ answer: null }),
    );
  });

  // A lookup is how data could leave by name alone.
  it('refuses a lookup of an unlisted name, one that only starts like a listed one, or one asking two things', () => {
    expect(checks.get('dns_unlisted')).toMatchObject({ rcode: 5 });
    expect(checks.get('dns_prefix')).toMatchObject({ rcode: 5 });
    expect(checks.get('dns_two_questions')).toMatchObject({ rcode: 5 });
  });

  // The agent starts on the first line the proxy prints.
  it('says it is listening first, then which listed name never resolved, and refuses it', () => {
    expect(proxyLines[0]).toMatchObject({ type: 'listening' });
    expect(proxyLines).toContainEqual(
      expect.objectContaining({ type: 'unresolved', name: UNRESOLVED }),
    );
    expect(checks.get('unresolved')?.status).not.toBe('200');
    expect(proxyLines).toContainEqual(
      expect.objectContaining({
        type: 'refused',
        serverName: UNRESOLVED,
        reason: 'could not be resolved when the run started',
      }),
    );
  });

  it('keeps TLS inspection active after a client rejects the proxy CA', () => {
    expect(checks.get('rejects_ca')).toMatchObject({ exit: 60 });
    expect(checks.get('still_requires_ca')).toMatchObject({ exit: 60 });
  });

  it('refuses TLS with no server name', () => {
    expect(checks.get('no_sni')).toMatchObject({ body: REFUSED });
  });

  it('refuses a colon in a server name or a nonnumeric Host port', () => {
    expect(checks.get('colon_sni')?.out).toContain(REFUSED);
    expect(checks.get('bad_host_port')).toMatchObject({ body: REFUSED });
  });

  it('refuses a DNS name with a colon', () => {
    expect(checks.get('dns_colon')).toMatchObject({ rcode: 5 });
  });

  it('refuses a listed name over TLS on a nonstandard port', () => {
    expect(checks.get('listed_wrong_port')).toMatchObject({ status: '502' });
    expect(
      proxyLines.some(
        ({ type, serverName, server }) =>
          type === 'refused' &&
          serverName === LISTED &&
          typeof server === 'string' &&
          server.endsWith(':8443'),
      ),
    ).toBe(true);
  });

  it('refuses the load balancer on a port other than the gateway port', () => {
    expect(checks.get('gateway_wrong_port')).toMatchObject({ body: REFUSED });
  });

  it('answers a direct DNS query to an outside IP with the proxy refusal', () => {
    expect(checks.get('external_dns')).toMatchObject({ rcode: 5, answers: 0 });
  });

  // Fails if someone drops the IPv6 sysctl from the agent's container or the
  // proxy's ip6tables policies.
  it('keeps IPv6 off in the agent and closed in the proxy', async () => {
    expect(checks.get('ipv6')).toMatchObject({ out: '1' });
    expect(await must(['exec', PROXY, 'ip6tables', '-S'])).toBe(
      [
        '-P INPUT DROP',
        '-P FORWARD DROP',
        '-P OUTPUT DROP',
        '-A INPUT -i lo -j ACCEPT',
        '-A OUTPUT -o lo -j ACCEPT',
      ].join('\n'),
    );
  });

  // mitmdump is root like everything in the proxy's container, so its
  // traffic is told apart only by where it goes.
  it("keeps the proxy's own output to loopback, replies, the pinned addresses and the gateway", async () => {
    const reached = await docker([
      'exec',
      PROXY,
      'curl',
      '-s',
      '-m',
      '5',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}',
      'https://example.org/',
    ]);
    expect(reached.stdout).not.toBe('200');
    const rules = await must(['exec', PROXY, 'iptables', '-S', 'OUTPUT']);
    expect(rules.split('\n').at(-1)).toBe('-A OUTPUT -j DROP');
    expect(rules).toMatch(
      new RegExp(
        `-A OUTPUT -d ${ALB_ADDRESS.replaceAll('.', '\\.')}/32 -o eth\\d -p tcp -m tcp --dport ${String(GATEWAY_PORT)} -j ACCEPT`,
      ),
    );
    expect(await must(['exec', PROXY, 'iptables', '-S', 'FORWARD'])).toBe(
      '-P FORWARD DROP',
    );
  }, 30_000);
});

// Fails if someone drops the rule that lets the proxy's own lookups reach the
// servers Docker forwards to from inside its namespace: on a host whose
// resolver is not loopback, a setup could then look nothing up.
it("lets the proxy ask the DNS servers Docker's resolver forwards to from its namespace", async () => {
  const root = await mkdtemp(join(tmpdir(), 'argus-setup-resolv-'));
  roots.push(root);
  await writeFile(
    join(root, 'resolv.conf'),
    [
      'nameserver 127.0.0.11',
      '# Based on host file: /etc/resolv.conf (internal resolver)',
      '# ExtServers: [10.99.0.2 host(192.168.65.7)]',
      '',
    ].join('\n'),
  );
  const proxy = `${OWNED}-setup-resolv-proxy-${PID}`;
  const run = `${OWNED}-setup-resolv-run-${PID}`;
  const outside = `${OWNED}-setup-resolv-outside-${PID}`;
  const extra = await networks.create({ run, outside });
  try {
    await docker(['rm', '--force', proxy]);
    await must([
      'run',
      '--detach',
      '--name',
      proxy,
      '--cap-add',
      'NET_ADMIN',
      '--user',
      '0:0',
      '--network',
      extra.run.name,
      '--network',
      extra.outside.name,
      '--mount',
      `type=bind,source=${join(root, 'resolv.conf')},target=/etc/resolv.conf,readonly`,
      '--mount',
      `type=bind,source=${root},target=/ca`,
      '--env',
      `ARGUS_RUN_SUBNET=${extra.run.subnet}`,
      '--env',
      `ARGUS_RUN_GATEWAY=${extra.run.gateway}`,
      '--env',
      `ARGUS_OUTSIDE_SUBNET=${extra.outside.subnet}`,
      '--env',
      `ARGUS_OUTSIDE_GATEWAY=${extra.outside.gateway}`,
      '--env',
      'ARGUS_PROXY={}',
      '--env',
      'ARGUS_PROXY_MODE=setup',
      '--env',
      `ARGUS_SETUP_ALLOWED_HOSTS=${UNRESOLVED}`,
      '--env',
      `ARGUS_GATEWAY_HOST=${GATEWAY_NAME}`,
      '--env',
      `ARGUS_GATEWAY_PORT=${String(GATEWAY_PORT)}`,
      '--env',
      `ARGUS_GATEWAY_ALB_CIDRS=${ALB_ADDRESS}/32`,
      '--entrypoint',
      '/usr/local/bin/argus-network-proxy',
      BASE,
    ]);
    for (let waited = 0; waited < 200; waited += 1) {
      if ((await docker(['logs', proxy])).stdout.includes('listening')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const rules = await must(['exec', proxy, 'iptables', '-S', 'OUTPUT']);
    for (const protocol of ['udp', 'tcp']) {
      expect(rules).toMatch(
        new RegExp(
          `-A OUTPUT -d 10\\.99\\.0\\.2/32 -o eth\\d -p ${protocol} -m ${protocol} --dport 53 -j ACCEPT`,
        ),
      );
    }
    expect(rules).not.toContain('192.168.65.7');
  } finally {
    await docker(['rm', '--force', proxy]);
    await networks.remove([extra.run.name, extra.outside.name]);
  }
}, 120_000);
