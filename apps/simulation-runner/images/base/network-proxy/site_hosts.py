"""Which host an address names, and whether it is one of the product's hosts.

The proxy's twin of the shared site rule in @agentrail/readiness-contracts:
`hostOf` (agentrail/packages/readiness-contracts/src/site.ts) and, for the host-only entries the
proxy is given, `isProductHost`
(agentrail/packages/contracts/src/brand-vaults/attempt-report-check.ts). Python cannot
import the TypeScript, so both sides read one fixture,
agentrail/packages/contracts/test/fixtures/product-hosts.json, each in its own test.

- `host_of`: the host an address (a URL, or a bare name such as a TLS server
  name) names, in lower case, without its user name, password, port or
  trailing dot; None when it names none. An address with a backslash names none: parsers disagree on it
  (`api.acme.com\\@attacker.com` is api.acme.com to WHATWG URL and
  attacker.com to urlsplit). So does a host that is not ASCII: the shared
  rule converts one by UTS-46, as WHATWG URL does, and Python's own `idna`
  codec is IDNA 2003, which reads `straße.de` as strasse.de where UTS-46
  reads xn--strae-oqa.de. With no UTS-46 package in the proxy's image, the
  proxy refuses such a host rather than read it as another; an exchange
  with one is kept as off the product's hosts.
- `on_hosts`: `*` is every host; `*.acme.com` is acme.com and every host
  under it; any other entry is that host exactly. Entries are any case.
- `self_test_applies`: whether Agentrail's Self-Test header goes on a
  request. Only when its TLS server name, read with `host_of`, equals a
  product host entry exactly: a `*` or `*.` entry names no host for this, so
  the header never reaches a server the run was not pointed at. Every
  authority the request names (`:authority` and each Host header) must be
  that same host, so a request for another site over the product's
  connection does not carry it. A model provider's host, or one the caller
  excludes (the credential gateway's), never gets it, even listed as a
  product host by mistake. A request a `route` rule sends to another origin
  (`route_to`) carries it only when that origin is itself HTTPS on a product
  host named exactly, by that same test: a preview deployment elsewhere, or
  plain HTTP, never gets the token.
- `key_swap_applies`: whether the test key goes on a connection, by its TLS
  server name compared exactly (any case, no trailing dot) with the key's
  hosts, which the API already read once with the shared `hostOf`
  (`keySwapHosts`). Nothing here parses them again: a second parser is how
  one host fact could name two hosts.

Run as a script, it reads one JSON row per line on stdin and writes one JSON
answer per line: for `{host, entry}`, whether that host is on that entry;
for `{sni, keyHosts}`, whether the key is swapped in; for
`{selfTestSni, authorities, productHosts, excludedHosts, routeTo}`, whether
the Self-Test header goes on. Its test drives it
that way.
"""

import json
import re
import sys
from urllib.parse import urlsplit


def host_of(address):
    text = address.strip()
    if "\\" in text:
        return None
    try:
        host = urlsplit(text if "://" in text else "//" + text).hostname
    except ValueError:
        # An invalid URL, such as an unclosed IPv6 bracket: no host.
        return None
    host = (host or "").rstrip(".")
    if host == "":
        return None
    return host if host.isascii() else None


def authority_host(authority):
    """The DNS host of an HTTP authority, with an optional numeric port."""
    if not re.fullmatch(r"[A-Za-z0-9.-]+(?::[0-9]+)?", authority):
        return None
    try:
        # urlsplit validates the numeric range only when port is read.
        port = urlsplit("//" + authority).port
    except ValueError:
        return None
    return host_of(authority) if port != 0 else None


def on_hosts(host, entries):
    """Whether a host (as `host_of` reads it, or None) is one of these."""
    if "*" in entries:
        return True
    if host is None:
        return False
    for entry in entries:
        one = entry.lower()
        if one == host:
            return True
        if one.startswith("*.") and (host == one[2:] or host.endswith("." + one[2:])):
            return True
    return False


# Model providers the agents call. The header is Agentrail's own and means
# nothing to them; a misconfigured product host must not send it there.
MODEL_PROVIDER_DOMAINS = (
    "anthropic.com",
    "openai.com",
    "openai.azure.com",
    "services.ai.azure.com",
    "cognitiveservices.azure.com",
    "googleapis.com",
    "x.ai",
    "mistral.ai",
    "openrouter.ai",
    "groq.com",
    "together.xyz",
    "fireworks.ai",
    "deepseek.com",
    "cohere.ai",
    "cohere.com",
    "perplexity.ai",
)


def _model_provider(host):
    # Bedrock by its own endpoints: a product may itself be served from
    # another amazonaws.com host (API Gateway, a load balancer).
    if host.endswith(".amazonaws.com") and host.split(".")[0].startswith("bedrock"):
        return True
    return any(_under(host, domain) for domain in MODEL_PROVIDER_DOMAINS)


def _under(host, domain):
    return host == domain or host.endswith("." + domain)


def self_test_applies(sni, authorities, product_hosts, excluded_hosts=(), route_to=None):
    if route_to is not None:
        try:
            to = urlsplit(route_to)
        except ValueError:
            return False
        if to.scheme != "https" or not self_test_applies(
            to.netloc, [to.netloc], product_hosts, excluded_hosts
        ):
            return False
    host = host_of(sni) if sni is not None else None
    if host is None:
        return False
    if _model_provider(host):
        return False
    if any(host_of(excluded) == host for excluded in excluded_hosts if excluded):
        return False
    exact = {
        named
        for named in (host_of(entry) for entry in product_hosts if "*" not in entry)
        if named is not None
    }
    if host not in exact:
        return False
    return len(authorities) > 0 and all(
        authority_host(authority) == host for authority in authorities
    )


def key_swap_applies(sni, key_hosts):
    if sni is None:
        return False
    return sni.lower().rstrip(".") in key_hosts


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for text in sys.stdin:
        if not text.strip():
            continue
        row = json.loads(text)
        if "selfTestSni" in row:
            answer = self_test_applies(
                row["selfTestSni"],
                row["authorities"],
                row["productHosts"],
                row.get("excludedHosts", []),
                row.get("routeTo"),
            )
        elif "sni" in row:
            answer = key_swap_applies(row["sni"], set(row["keyHosts"]))
        else:
            answer = on_hosts(host_of(row["host"]), [row["entry"]])
        sys.stdout.write(json.dumps(answer) + "\n")
