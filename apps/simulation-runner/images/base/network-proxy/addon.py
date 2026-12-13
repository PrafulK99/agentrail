"""The run's network record: mitmproxy's addon (runtime LLD 5.1).

network-proxy.sh sends every TCP connection and every DNS question from the
run network to mitmproxy, and argus-setup sends its requests to mitmproxy's
second listener. This addon decides what each connection is, puts the test
key in where the run's product is, and writes one JSON line per exchange and
per DNS question to descriptor 3, which is the container's stdout: the
runner stores those lines, in order, as the run's network.jsonl. Nothing else
is ever written there.

- Decrypt, or pass through. A client that completes the handshake with this
  run's certificate is decrypted. One that refuses it has that server name
  passed through undecrypted from then on, and each such connection is a line
  that says so. A client that only disconnected during the handshake refused
  nothing. Chromium's closes of the connections it opened in parallel can
  arrive as "connection closed early" instead, which counts as a refusal
  (runtime LLD 5.1, "Known behaviour").
- The swap. On a decrypted request to one of the key's hosts, the placeholder
  is replaced by the key in the headers, the URL and the body. The host is
  the server name mitmproxy verified the server's certificate against, in
  any case, compared exactly with the key's hosts as the API read them
  (site_hosts.py `key_swap_applies`), never the Host header: a Host header
  naming the product on a connection to any other server must not carry the
  key there. The line records the request as the
  client sent it, with the placeholder.
- Self-Test. Where the proxy input carries `selfTestToken`, a decrypted
  request is sent with `X-Agentrail-Self-Test: <token>`, so the product's
  Actor Trust keeps the run out of its graph, only when its TLS server name
  equals a `productHosts` entry exactly (no `*` or `*.` entry counts), every
  authority it names is that host, and the host is neither a model provider
  nor the credential gateway (site_hosts.py `self_test_applies`). The line
  records the request as the client sent it, and the runner masks the token
  in everything it stores.
- Headers and bodies only where they are read. An exchange with a host
  outside the proxy input's `productHosts` keeps its method, URL, status and
  timing, each body's size, and a failed response's body
  (exchange_record.py says why).
- Cookies and credentials. Each cookie's value, and in a run's record each
  credential in an Authorization, Proxy-Authorization, X-Api-Key or Api-Key
  header, is written as a marker (recorded_headers.py says which part): a session the
  product issues, a token the agent got from it or a key it created there,
  is never one the run's secret marker was told. Each credential seen
  (seen_credentials.py says which) is also written, one JSON string per
  line, to the file at a run's `seenSecretsFile`, which only this container
  mounts, or a discovery attempt's `ARGUS_SECRETS_FD`: whoever stores the
  record masks each one wherever else it appears.
- Test rules (recommendations LLD, section 15; PR checks LLD, section 2). A
  test side's rules are the file at the proxy input's `rulesFile` (an install
  probe has none), each with its own `mode`. A rule matches as proxy_rules.py
  says. In `apply` mode, a `replace` rule answers the request with its own
  status, type and body, and the live product is never called; a `patch`
  rule swaps its passages into the live response when every `before` is
  found exactly once in the decoded body, else the live response is served;
  a `route` rule sends the request to its origin, path and query kept. In
  `mark` mode nothing is changed. Every exchange a rule matched carries
  `rule`, its id, and `ruleApplies`: in `mark` mode whether it would have
  applied, in `apply` mode whether it did. A `replace` or `route` applies
  unless the exchange failed; an exchange that failed never did. The request
  is recorded as the client sent it.
- The credential gateway's own traffic passes through untouched and
  unrecorded: model calls are the gateway's to record. A connection is the
  gateway's when its original destination is in a subnet reserved for
  the gateway ALB, on the gateway's port. Local and legacy direct addresses
  are checked against DNS. Never trust a client-supplied Host or SNI.
- Disposable email domains (`disposable_domains.py`) are refused in normal runs
  (`not SETUP`) at DNS (`REFUSED`), TLS (`server_connect` refused with a
  `refused` line), and HTTP (`request` answered 403), so simulated agents
  cannot sign up for throwaway inboxes.
- An SDK setup's proxy (ARGUS_PROXY_MODE=setup) reaches only the names
  network-proxy.sh resolved at its start (ARGUS_SETUP_PINNED), over TLS, at
  those addresses, and the gateway through its load balancer's subnets
  alone: the direct-address lookup above is never made. Every other
  connection is refused before mitmproxy connects anywhere (`server_connect`,
  under the `lazy` strategy), and a decrypted request whose Host is not the
  name its TLS hello gave is answered 403, so a listed name cannot carry a
  request to another site behind the same server. DNS is answered here: a
  listed name with its pinned addresses, the gateway's name with only those
  of its live addresses that are in the load balancer's subnets, and every
  other question refused. Each refusal is a line.

Anything that goes wrong in a way this file does not name ends mitmproxy,
with the reason on stderr, and the runner records the network as stopping.
"""

import asyncio
import base64
import binascii
import json
import os
import shutil
import socket
import sys
from datetime import datetime, timezone
from ipaddress import ip_address, ip_network
from urllib.parse import urlsplit

from mitmproxy import ctx, dns, http, tcp, tls
from mitmproxy.proxy import layers

# Beside this file; mitmproxy puts a script's directory on the import path
# while it loads it.
from disposable_domains import is_disposable_domain
from exchange_record import recorded
from listener_clients import client_of
from proxy_rules import match_rule, patched
from recorded_headers import placeholder_forms, recorded_headers
from seen_credentials import credentials_in
from site_hosts import authority_host, key_swap_applies, self_test_applies

OUT = os.fdopen(3, "w", buffering=1, encoding="utf-8")

def env_key(canonical: str, legacy: str) -> str:
    return canonical if canonical in os.environ else legacy


PROXY = json.loads(os.environ[env_key("AGENTRAIL_PROXY", "ARGUS_PROXY")])
KEY_SWAP = PROXY.get("keySwap")
_RAW_SWAPS = list(PROXY.get("keySwaps") or [])
if KEY_SWAP is not None and not any(
    s.get("placeholder") == KEY_SWAP.get("placeholder") for s in _RAW_SWAPS
):
    _RAW_SWAPS.insert(0, KEY_SWAP)
KEY_SWAPS = tuple(_RAW_SWAPS)
# Absent for an install probe, whose network is not stored.
PRODUCT_HOSTS = set(PROXY.get("productHosts", []))
SELF_TEST_TOKEN = PROXY.get("selfTestToken")
SELF_TEST_HEADER = "X-Agentrail-Self-Test"
# Absent for an install probe, which is never a test run.
if "rulesFile" in PROXY:
    with open(PROXY["rulesFile"], encoding="utf-8") as rules_file:
        RULES = json.load(rules_file)
else:
    RULES = []
# Absent for an install probe, whose container calls no gateway.
GATEWAY_HOST = os.environ.get(env_key("AGENTRAIL_GATEWAY_HOST", "ARGUS_GATEWAY_HOST"))
GATEWAY_PORT = int(os.environ[env_key("AGENTRAIL_GATEWAY_PORT", "ARGUS_GATEWAY_PORT")]) if GATEWAY_HOST else None
GATEWAY_ALB_SUBNETS = tuple(
    ip_network(cidr) for cidr in os.environ.get(env_key("AGENTRAIL_GATEWAY_ALB_CIDRS", "ARGUS_GATEWAY_ALB_CIDRS"), "").split(",") if cidr
)
# An SDK setup's proxy: each listed name, lowercased, with the IPv4 addresses
# it resolved to at the start, none for one that did not resolve.
SETUP = os.environ.get(env_key("AGENTRAIL_PROXY_MODE", "ARGUS_PROXY_MODE")) == "setup"
PINNED = (
    {name.lower().rstrip("."): tuple(found) for name, found in json.loads(os.environ[env_key("AGENTRAIL_SETUP_PINNED", "ARGUS_SETUP_PINNED")]).items()}
    if SETUP
    else {}
)
# A brand discovery attempt only: the client to write for a listener
# (listener_clients.py), and where each credential seen in a sign-in header
# is told to the recorder (seen_credentials.py). A run sets neither.
LISTENER_CLIENTS = PROXY.get("listenerClients", {})
# A run's proxy writes each credential it sees to `seenSecretsFile`
# instead, for the runner to mask at storing; an install probe has neither.
if env_key("AGENTRAIL_SECRETS_FD", "ARGUS_SECRETS_FD") in os.environ:
    SECRETS = os.fdopen(int(os.environ[env_key("AGENTRAIL_SECRETS_FD", "ARGUS_SECRETS_FD")]), "w", buffering=1, encoding="utf-8")
elif "seenSecretsFile" in PROXY:
    SECRETS = open(PROXY["seenSecretsFile"], "a", buffering=1, encoding="utf-8")
else:
    SECRETS = None

# Server names that refused this run's certificate once: never intercepted again.
passthrough = set()


def at(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def write(line):
    OUT.write(json.dumps(line, separators=(",", ":"), ensure_ascii=False) + "\n")


def listener(connection):
    return connection.proxy_mode.full_spec


def client_name(connection):
    return client_of(LISTENER_CLIENTS, listener(connection), connection.peername[0])


# Each credential already written to SECRETS.
told = set()


def tell_credentials(headers):
    if SECRETS is None:
        return
    pairs = [(name.decode("latin-1"), value.decode("utf-8", "replace")) for name, value in headers.fields]
    kept = set()
    for swap in KEY_SWAPS:
        kept.update(placeholder_forms(swap["placeholder"]))
    for credential in credentials_in(pairs):
        # The test key's placeholder is what the agent was handed in place of
        # the key: worth nothing, and the record keeps it. A credential sent
        # on every request is written once: the runner reads this file again
        # for each line of the live log.
        if credential in kept or credential in told:
            continue
        told.add(credential)
        SECRETS.write(json.dumps(credential, ensure_ascii=False) + "\n")


def headers_of(headers):
    pairs = [(name.decode("latin-1"), value.decode("utf-8", "replace")) for name, value in headers.fields]
    return recorded_headers(
        pairs,
        # A run's record; a brand discovery attempt's recorder masks these itself.
        "seenSecretsFile" in PROXY,
        placeholders=[swap["placeholder"] for swap in KEY_SWAPS],
    )


def body_of(message):
    """The whole body, as text when it is UTF-8, else as base64 and said so."""
    content = message.get_content(strict=False)
    if not content:
        return {}
    try:
        return {"body": content.decode("utf-8")}
    except UnicodeDecodeError:
        return {"body": base64.b64encode(content).decode("ascii"), "bodyEncoding": "base64"}


def running():
    # Every listener is up once this is called, and the CA mitmproxy made in
    # its fresh confdir exists: the public half goes where the agent's and
    # the browser's containers read it, then the runner is told.
    certificate = os.path.join(ctx.options.confdir, "mitmproxy-ca-cert.pem")
    shutil.copyfile(certificate, "/ca/run-ca.pem")
    os.chmod("/ca/run-ca.pem", 0o644)
    started = at(datetime.now(timezone.utc).timestamp())
    write({"type": "listening", "startedAt": started})
    # After the listening line, which the runner starts the agent on.
    for name, found in PINNED.items():
        if not found:
            write({"type": "unresolved", "name": name, "startedAt": started})


def named(name):
    """A server name as the setup allowlist compares it, or None."""
    return name.lower().rstrip(".") if name else None


def in_gateway_subnets(address):
    destination = ip_address(address)
    return any(destination in network for network in GATEWAY_ALB_SUBNETS)


def setup_refusal(server, client):
    """Why a setup's connection to `server` may not be made, or None."""
    host, port = server
    if GATEWAY_HOST is not None and port == GATEWAY_PORT and in_gateway_subnets(host):
        return None
    name = named(client.sni)
    if name is None:
        return "not a TLS connection, which alone says where it is going"
    if name not in PINNED:
        return "not on this run's network allowlist"
    if not PINNED[name]:
        return "could not be resolved when the run started"
    if port != 443 or host not in PINNED[name]:
        return "not where the name was resolved to when the run started"
    return None


async def next_layer(nextlayer):
    if GATEWAY_HOST is None or nextlayer.context.client.transport_protocol != "tcp":
        return
    if listener(nextlayer.context.client) != "transparent@8080":
        return
    address = nextlayer.context.server.address
    if address is None or address[1] != GATEWAY_PORT:
        return
    if in_gateway_subnets(address[0]):
        nextlayer.layer = layers.TCPLayer(nextlayer.context, ignore=True)
        return
    # A setup reaches the gateway through its load balancer alone, never the
    # task's direct address, which the setup host's firewall refuses too.
    if SETUP:
        return
    # Local and Cloud Map callers still use the direct address. The resolver
    # runs off the event loop so other flows can progress during a lookup.
    try:
        found = await asyncio.get_running_loop().getaddrinfo(
            GATEWAY_HOST, GATEWAY_PORT, family=socket.AF_INET, type=socket.SOCK_STREAM
        )
    except socket.gaierror as error:
        print(f"the credential gateway's name {GATEWAY_HOST} could not be looked up, so the connection to {address[0]}:{address[1]} is recorded: {error}", file=sys.stderr)
        return
    if address[0] in {entry[4][0] for entry in found}:
        nextlayer.layer = layers.TCPLayer(nextlayer.context, ignore=True)


def tls_clienthello(data: tls.ClientHelloData):
    # A setup's listed name goes where it was resolved to at the start, not
    # where the agent aimed it: a program can put any name in a hello. Not
    # yet connected (`lazy`), so `server_connect` sees where it will go.
    sni = named(data.client_hello.sni)
    address = data.context.server.address
    if SETUP and address is not None and address[1] == 443:
        pinned = PINNED.get(sni)
        if pinned and address[0] not in pinned:
            data.context.server.address = (pinned[0], 443)
    name = data.client_hello.sni or (address[0] if address else None)
    if not SETUP and name in passthrough:
        data.ignore_connection = True
        client = data.context.client
        write({
            "type": "passthrough",
            "listener": listener(client),
            "client": client_name(client),
            "server": f"{data.context.server.address[0]}:{data.context.server.address[1]}",
            "serverName": data.client_hello.sni,
            "decrypted": False,
            "keyPlaced": False,
            "startedAt": at(client.timestamp_start),
        })


def tls_failed_client(data: tls.TlsData):
    client = data.context.client
    error = str(data.conn.error)
    # A socket abandoned mid-handshake is not a refusal (the spike's rule,
    # measured on 19 clients).
    refused = "disconnected during the handshake" not in error
    if refused and not SETUP:
        address = data.context.server.address
        name = client.sni or (address[0] if address else None)
        if name is not None:
            passthrough.add(name)
    write({
        "type": "tls_refused" if refused else "tls_abandoned",
        "listener": listener(client),
        "client": client_name(client),
        "serverName": client.sni,
        "error": error,
        "startedAt": at(client.timestamp_start),
    })


def server_connect(data):
    if not SETUP:
        if is_disposable_domain(named(data.client.sni)):
            data.server.error = "refused: disposable email domain"
            write({
                "type": "refused",
                "listener": listener(data.client),
                "client": client_name(data.client),
                "server": f"{data.server.address[0]}:{data.server.address[1]}",
                "serverName": data.client.sni,
                "reason": "disposable email domain",
                "startedAt": at(data.client.timestamp_start),
            })
        return
    why = setup_refusal(data.server.address, data.client)
    if why is None:
        return
    data.server.error = f"refused by the setup allowlist: {why}"
    write({
        "type": "refused",
        "listener": listener(data.client),
        "client": client_name(data.client),
        "server": f"{data.server.address[0]}:{data.server.address[1]}",
        "serverName": data.client.sni,
        "reason": why,
        "startedAt": at(data.client.timestamp_start),
    })


def basic_swapped(header, placeholder, value):
    """A Basic credential with the key in place of the placeholder, or None
    when it does not hold the placeholder or is not base64."""
    try:
        decoded = base64.b64decode(header[6:].strip(), validate=True)
    except binascii.Error:
        return None
    if placeholder.encode() not in decoded:
        return None
    return header[:6] + base64.b64encode(decoded.replace(placeholder.encode(), value.encode()))


def request(flow: http.HTTPFlow):
    r = flow.request
    tell_credentials(r.headers)
    # As the client sent it, before anything is changed.
    flow.metadata["argus_sent"] = {
        "method": r.method,
        "url": r.pretty_url,
        "headers": headers_of(r.headers),
        **body_of(r),
    }
    if SETUP:
        hosts = r.headers.get_all("host")
        authorities = [r.authority, *hosts] if r.authority else hosts
        sni = named(flow.client_conn.sni)
        if (
            r.scheme != "https"
            or sni is None
            or not authorities
            or len(hosts) > 1
            or any(authority_host(authority) != sni for authority in authorities)
        ):
            # Answered here, so nothing is sent: plain HTTP, which names a
            # site per request, or a request for another site than the one
            # the hello named.
            flow.response = http.Response.make(
                403, b"refused by the setup allowlist", {"content-type": "text/plain"}
            )
        return
    host_headers = r.headers.get_all("host")
    if is_disposable_domain(r.host) or any(
        is_disposable_domain(authority_host(host)) for host in host_headers
    ):
        flow.response = http.Response.make(
            403, b"refused: disposable email domain", {"content-type": "text/plain"}
        )
        return
    placed = False
    sni = flow.server_conn.sni
    rule = match_rule(RULES, r.method, flow.metadata["argus_sent"]["url"])
    if SELF_TEST_TOKEN is not None and r.scheme == "https":
        authorities = [r.authority, *host_headers] if r.authority else host_headers
        excluded = [GATEWAY_HOST] if GATEWAY_HOST else []
        # Decided against where the request finally goes: a `route` rule
        # applied below sends it to the rule's origin instead.
        route_to = (
            rule["to"]
            if rule is not None and rule["kind"] == "route" and rule["mode"] == "apply"
            else None
        )
        if self_test_applies(sni, authorities, PRODUCT_HOSTS, excluded, route_to):
            r.headers[SELF_TEST_HEADER] = SELF_TEST_TOKEN
    if r.scheme == "https":
        for swap in KEY_SWAPS:
            if not key_swap_applies(sni, swap["hosts"]):
                continue
            placeholder, value = swap["placeholder"], swap["value"]
            fields = []
            for name, header in r.headers.fields:
                if placeholder.encode() in header:
                    header = header.replace(placeholder.encode(), value.encode())
                    placed = True
                elif name.lower() == b"authorization" and header[:6].lower() == b"basic ":
                    # `basic` sends base64(<placeholder>:), so the placeholder is
                    # only there once the credential is decoded.
                    swapped = basic_swapped(header, placeholder, value)
                    if swapped is not None:
                        header = swapped
                        placed = True
                fields.append((name, header))
            r.headers.fields = tuple(fields)
            if placeholder in r.path:
                r.path = r.path.replace(placeholder, value)
                placed = True
            content = r.get_content(strict=False)
            if content and placeholder.encode() in content:
                # The setter recomputes the length.
                r.set_content(content.replace(placeholder.encode(), value.encode()))
                placed = True
    flow.metadata["argus_key_placed"] = placed
    if rule is None:
        return
    flow.metadata["argus_rule"] = rule
    if rule["kind"] == "replace":
        flow.metadata["argus_rule_applies"] = True
        if rule["mode"] == "apply":
            # mitmproxy answers this itself: the live product is never called.
            flow.response = http.Response.make(
                rule["status"], rule["body"].encode("utf-8"), {"content-type": rule["contentType"]}
            )
    elif rule["kind"] == "route":
        # Applies unless the exchange then fails (`error` sets it false).
        flow.metadata["argus_rule_applies"] = True
        if rule["mode"] == "apply":
            # The request goes to the rule's origin, its path and query kept;
            # the Host (or :authority) names that origin, as a preview
            # deployment is served by its own name. What the agent sent, and
            # the record, keep the normal address.
            to = urlsplit(rule["to"])
            r.scheme = to.scheme
            r.host = to.hostname
            r.port = to.port or (443 if to.scheme == "https" else 80)
            r.host_header = to.netloc
    else:
        # Worked out from the live body in `response`; an exchange that fails
        # first never applied it.
        flow.metadata["argus_rule_applies"] = False


def exchange(flow: http.HTTPFlow, outcome):
    r = flow.request
    end = flow.response.timestamp_end if flow.response and flow.response.timestamp_end else datetime.now(timezone.utc).timestamp()
    # A request that failed before it was read whole never reached `request`,
    # so nothing was changed in it: it is recorded as it stands.
    sent = flow.metadata["argus_sent"] if "argus_sent" in flow.metadata else {
        "method": r.method, "url": r.pretty_url, "headers": headers_of(r.headers), **body_of(r),
    }
    write(recorded({
        "type": "exchange",
        "listener": listener(flow.client_conn),
        "client": client_name(flow.client_conn),
        "request": sent,
        **outcome,
        "decrypted": r.scheme == "https",
        "keyPlaced": flow.metadata.get("argus_key_placed", False),
        **({"rule": flow.metadata["argus_rule"]["id"], "ruleApplies": flow.metadata["argus_rule_applies"]}
           if "argus_rule" in flow.metadata else {}),
        "ms": round((end - r.timestamp_start) * 1000),
        "startedAt": at(r.timestamp_start),
    }, PRODUCT_HOSTS))


def patch_response(flow: http.HTTPFlow, rule):
    text = flow.response.get_text(strict=False)
    new = None if text is None else patched(text, rule["passages"])
    flow.metadata["argus_rule_applies"] = new is not None
    if rule["mode"] == "apply" and new is not None:
        # Re-encoded to the response's charset and content-encoding, and the
        # length recomputed.
        flow.response.set_text(new)


def response(flow: http.HTTPFlow):
    tell_credentials(flow.response.headers)
    rule = flow.metadata.get("argus_rule")
    if rule is not None and rule["kind"] == "patch":
        patch_response(flow, rule)
    exchange(flow, {"response": {"status": flow.response.status_code, "headers": headers_of(flow.response.headers), **body_of(flow.response)}})


def error(flow: http.HTTPFlow):
    # A request that failed before it was read whole never reached `request`,
    # so its rule is matched here.
    rule = flow.metadata["argus_rule"] if "argus_rule" in flow.metadata else match_rule(RULES, flow.request.method, flow.request.pretty_url)
    if rule is not None:
        flow.metadata["argus_rule"] = rule
        flow.metadata["argus_rule_applies"] = False
    exchange(flow, {"error": str(flow.error)})


def tcp_end(flow: tcp.TCPFlow):
    # A TCP connection that is not HTTP: who it was to and how much went
    # each way. Its bytes are not HTTP, so there is no request to record.
    sent = sum(len(m.content) for m in flow.messages if m.from_client)
    received = sum(len(m.content) for m in flow.messages if not m.from_client)
    write({
        "type": "tcp",
        "listener": listener(flow.client_conn),
        "client": client_name(flow.client_conn),
        "server": f"{flow.server_conn.address[0]}:{flow.server_conn.address[1]}",
        "sent": sent,
        "received": received,
        **({"error": str(flow.error)} if flow.error else {}),
        "startedAt": at(flow.client_conn.timestamp_start),
    })


tcp_error = tcp_end


def dns_line(flow: dns.DNSFlow, outcome):
    question = flow.request.question
    write({
        "type": "dns",
        "listener": listener(flow.client_conn),
        "client": client_name(flow.client_conn),
        "question": {"name": question.name, "type": dns.types.to_str(question.type)} if question else None,
        **outcome,
        "startedAt": at(flow.request.timestamp),
    })


async def dns_request(flow: dns.DNSFlow):
    if not SETUP:
        if any(is_disposable_domain(named(question.name)) for question in flow.request.questions):
            flow.response = flow.request.fail(dns.response_codes.REFUSED)
        return
    questions = flow.request.questions
    # All of a query is answered, so all of it must be the one name checked.
    if len(questions) != 1:
        flow.response = flow.request.fail(dns.response_codes.REFUSED)
        return
    question = questions[0]
    name = named(question.name)
    if name in PINNED and PINNED[name]:
        found = PINNED[name]
    elif GATEWAY_HOST is not None and name == named(GATEWAY_HOST):
        # The load balancer's addresses move, so they are looked up live,
        # and only the ones in its subnets are given.
        try:
            entries = await asyncio.get_running_loop().getaddrinfo(
                GATEWAY_HOST, GATEWAY_PORT, family=socket.AF_INET, type=socket.SOCK_STREAM
            )
        except socket.gaierror as error:
            print(f"the credential gateway's name {GATEWAY_HOST} could not be looked up: {error}", file=sys.stderr)
            flow.response = flow.request.fail(dns.response_codes.SERVFAIL)
            return
        found = sorted({entry[4][0] for entry in entries if in_gateway_subnets(entry[4][0])})
        if not found:
            flow.response = flow.request.fail(dns.response_codes.REFUSED)
            return
    else:
        flow.response = flow.request.fail(dns.response_codes.REFUSED)
        return
    # IPv6 is off in a setup, so a name has no other address to give.
    flow.response = flow.request.succeed(
        [dns.ResourceRecord.A(question.name, ip_address(address)) for address in found]
        if question.type == dns.types.A
        else []
    )


def dns_response(flow: dns.DNSFlow):
    dns_line(flow, {
        "rcode": dns.response_codes.to_str(flow.response.response_code),
        "answers": [str(answer) for answer in flow.response.answers],
    })


def dns_error(flow: dns.DNSFlow):
    dns_line(flow, {"error": str(flow.error)})
