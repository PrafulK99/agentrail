import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Disposable email domain matching (`images/base/network-proxy/disposable_domains.py`)
 * and the proxy addon's refusal hooks (`images/base/network-proxy/addon.py`) for
 * DNS, TLS `server_connect`, and HTTP `request`.
 */

const NETWORK_PROXY_DIR = resolve(
  import.meta.dirname,
  '..',
  'images/base/network-proxy',
);

const PYTHON_HARNESS = `
import asyncio
import json
import os
import sys
import tempfile
import types

sys.path.insert(0, sys.argv[1])

# Keep these rows deterministic even when the package is installed on the host.
stub = types.ModuleType("disposable_email_domains")
stub.blocklist = {
    "euploading.com",
    "sharklasers.com",
    "guerrillamail.com",
    "mail.tm",
    "temp-mail.org",
    "1secmail.com",
    "disposable.test",
}
sys.modules["disposable_email_domains"] = stub

from disposable_domains import is_disposable_domain

mode = sys.argv[2]

if mode == "domains":
    hosts = json.loads(sys.stdin.read())
    sys.stdout.write(json.dumps([is_disposable_domain(host) for host in hosts]))
    sys.exit(0)

# Stub mitmproxy modules so addon.py can be imported and exercised on the host.
mitmproxy_mod = types.ModuleType("mitmproxy")
mitmproxy_mod.ctx = types.SimpleNamespace(options=types.SimpleNamespace(confdir="/tmp"))

dns_mod = types.ModuleType("mitmproxy.dns")
dns_mod.DNSFlow = object
dns_mod.response_codes = types.SimpleNamespace(REFUSED=5, SERVFAIL=2)
dns_mod.types = types.SimpleNamespace(A=1, to_str=lambda t: "A")
dns_mod.ResourceRecord = types.SimpleNamespace(A=lambda name, ip: (name, str(ip)))

class FakeResponse:
    def __init__(self, status_code, content, headers):
        self.status_code = status_code
        self.content = content
        self.headers = headers

http_mod = types.ModuleType("mitmproxy.http")
http_mod.HTTPFlow = object
http_mod.Response = types.SimpleNamespace(
    make=lambda status, body, headers: FakeResponse(status, body, headers)
)

tcp_mod = types.ModuleType("mitmproxy.tcp")
tcp_mod.TCPFlow = object

tls_mod = types.ModuleType("mitmproxy.tls")
tls_mod.ClientHelloData = object
tls_mod.TlsData = object

proxy_mod = types.ModuleType("mitmproxy.proxy")
layers_mod = types.ModuleType("mitmproxy.proxy.layers")
proxy_mod.layers = layers_mod

mitmproxy_mod.dns = dns_mod
mitmproxy_mod.http = http_mod
mitmproxy_mod.tcp = tcp_mod
mitmproxy_mod.tls = tls_mod

sys.modules["mitmproxy"] = mitmproxy_mod
sys.modules["mitmproxy.dns"] = dns_mod
sys.modules["mitmproxy.http"] = http_mod
sys.modules["mitmproxy.tcp"] = tcp_mod
sys.modules["mitmproxy.tls"] = tls_mod
sys.modules["mitmproxy.proxy"] = proxy_mod
sys.modules["mitmproxy.proxy.layers"] = layers_mod

out_file = tempfile.TemporaryFile(mode="w+b")
if out_file.fileno() == 3:
    out_file = os.fdopen(os.dup(3), "w+b")
os.dup2(out_file.fileno(), 3)
os.environ["ARGUS_PROXY"] = "{}"
os.environ.pop("ARGUS_PROXY_MODE", None)
os.environ.pop("ARGUS_GATEWAY_HOST", None)

import addon  # noqa: E402


class FakeHeaders:
    def __init__(self, pairs):
        self.fields = tuple((k.encode("latin-1"), v.encode("utf-8")) for k, v in pairs)
        self._pairs = pairs

    def get_all(self, name):
        lower = name.lower()
        return [v for k, v in self._pairs if k.lower() == lower]


def read_out_lines():
    addon.OUT.flush()
    out_file.seek(0)
    raw = out_file.read().decode("utf-8").strip()
    return [json.loads(line) for line in raw.split("\\n") if line]


if mode == "dns":
    names = json.loads(sys.stdin.read())
    results = []
    for name in names:
        req = types.SimpleNamespace(
            questions=[types.SimpleNamespace(name=name, type=1)],
            fail=lambda code: {"rcode": code},
        )
        flow = types.SimpleNamespace(request=req, response=None)
        asyncio.run(addon.dns_request(flow))
        results.append(flow.response)
    sys.stdout.write(json.dumps(results))

elif mode == "server_connect":
    snis = json.loads(sys.stdin.read())
    errors = []
    for sni in snis:
        client = types.SimpleNamespace(
            sni=sni,
            proxy_mode=types.SimpleNamespace(full_spec="transparent@8080"),
            peername=("10.0.0.2", 50000),
            timestamp_start=1700000000.0,
        )
        server = types.SimpleNamespace(address=("198.51.100.10", 443), error=None)
        data = types.SimpleNamespace(client=client, server=server)
        addon.server_connect(data)
        errors.append(server.error)
    sys.stdout.write(json.dumps({"errors": errors, "events": read_out_lines()}))

elif mode == "request":
    cases = json.loads(sys.stdin.read())
    results = []
    for case in cases:
        req = types.SimpleNamespace(
            method="GET",
            scheme=case.get("scheme", "https"),
            host=case["host"],
            pretty_url=f"https://{case['host']}/",
            headers=FakeHeaders(case.get("headers", [])),
            authority="",
            get_content=lambda strict=False: b"",
        )
        flow = types.SimpleNamespace(
            request=req,
            metadata={},
            response=None,
            client_conn=types.SimpleNamespace(sni=case["host"]),
            server_conn=types.SimpleNamespace(sni=case["host"]),
        )
        addon.request(flow)
        if flow.response is None:
            results.append(None)
        else:
            results.append({
                "status": flow.response.status_code,
                "body": flow.response.content.decode("utf-8"),
                "headers": flow.response.headers,
            })
    sys.stdout.write(json.dumps(results))
`;

function runHarness<T>(mode: string, payload: unknown): T {
  const run = spawnSync(
    'python3',
    ['-B', '-E', '-s', '-c', PYTHON_HARNESS, NETWORK_PROXY_DIR, mode],
    {
      input: JSON.stringify(payload),
      encoding: 'utf8',
    },
  );
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout) as T;
}

describe('disposable_domains.py', () => {
  // Fails if someone drops normalization or parent-domain suffix matching in
  // is_disposable_domain, or adds agentmail.to / example.com to the blocklist.
  it('blocks disposable domains and subdomains while allowing normal domains and agentmail.to', () => {
    const hosts = [
      'euploading.com',
      'sharklasers.com',
      'guerrillamail.com',
      'mail.tm',
      'temp-mail.org',
      '1secmail.com',
      'api.mail.tm',
      'www.disposable.test',
      'foo.disposable.test',
      'SUB.DISPOSABLE.TEST.',
      'example.com',
      'agentmail.to',
      'api.agentmail.to',
      'notmail.tm',
      '',
      '.',
      null,
    ];
    expect(runHarness<boolean[]>('domains', hosts)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('addon.py disposable email domain refusals', () => {
  // Fails if someone removes the disposable-domain check from dns_request in
  // normal mode (not SETUP): DNS lookups for temp-mail domains would resolve.
  it('refuses DNS queries for disposable domains and allows others', () => {
    const answers = runHarness<({ rcode: number } | null)[]>('dns', [
      'euploading.com',
      'API.MAIL.TM.',
      'example.com',
      'agentmail.to',
    ]);
    expect(answers).toEqual([{ rcode: 5 }, { rcode: 5 }, null, null]);
  });

  // Fails if someone removes the disposable-domain check from server_connect
  // in normal mode: TLS connections to temp-mail domains would connect.
  it('refuses TLS server_connect for disposable SNIs and emits a refused event', () => {
    const result = runHarness<{
      errors: (string | null)[];
      events: Record<string, unknown>[];
    }>('server_connect', [
      'api.mail.tm',
      'www.disposable.test.',
      'example.com',
      'agentmail.to',
    ]);
    expect(result.errors).toEqual([
      'refused: disposable email domain',
      'refused: disposable email domain',
      null,
      null,
    ]);
    expect(result.events).toHaveLength(2);
    expect(result.events[0]).toMatchObject({
      type: 'refused',
      listener: 'transparent@8080',
      server: '198.51.100.10:443',
      serverName: 'api.mail.tm',
      reason: 'disposable email domain',
    });
    expect(result.events[1]).toMatchObject({
      type: 'refused',
      serverName: 'www.disposable.test.',
      reason: 'disposable email domain',
    });
  });

  // Fails if someone removes the disposable-domain check on r.host or Host
  // headers in request: HTTP requests to temp-mail services would go upstream.
  it('answers 403 for HTTP requests targeting a disposable host or Host header', () => {
    const results = runHarness<
      ({
        status: number;
        body: string;
        headers: Record<string, string>;
      } | null)[]
    >('request', [
      { host: 'euploading.com', headers: [['Host', 'euploading.com']] },
      { host: '198.51.100.10', headers: [['Host', 'API.MAIL.TM:443']] },
      { host: 'example.com', headers: [['Host', 'example.com']] },
      { host: 'agentmail.to', headers: [['Host', 'agentmail.to']] },
    ]);
    expect(results).toEqual([
      {
        status: 403,
        body: 'refused: disposable email domain',
        headers: { 'content-type': 'text/plain' },
      },
      {
        status: 403,
        body: 'refused: disposable email domain',
        headers: { 'content-type': 'text/plain' },
      },
      null,
      null,
    ]);
  });
});
