"""Which test rule an exchange matches, and a patch rule's new body
.

Pure, so it runs without mitmproxy: addon.py asks it with the request's
method and URL, and with the live body for a `patch` rule.

- A `patch` or `replace` rule matches the same method and the same address:
  scheme lowercased, the host as site_hosts.py reads it (lower case, no
  port, no trailing dot) as a route's is, fragments ignored. The query counts only when
  the rule's URL has one, so a page fetched with a tracking query is still
  the page.
- A `route` rule matches any
  method on its host, without case or port, and, when it has a path prefix,
  that path or a path under it ("/docs" holds "/docs/send", not "/docsearch").
- A `patch` applies only when every passage's `before` occurs exactly once in
  the body: a passage found twice would make "which one" a guess.

Run as a script, it reads one JSON question per line on stdin and writes one
JSON answer per line: the matching rule's id or null for `match`, the new
body or null for `patch`. Its test drives it that way.
"""

import json
import sys
from urllib.parse import urlsplit

from site_hosts import host_of


def address(url, with_query):
    parts = urlsplit(url)
    return (parts.scheme.lower(), host_of(url), parts.path, parts.query if with_query else "")


def same_address(rule_url, url):
    with_query = urlsplit(rule_url).query != ""
    return address(rule_url, with_query) == address(url, with_query)


def under(path, prefix):
    # "/docs" holds "/docs" and "/docs/send", never "/docsearch".
    return path == prefix or path.startswith(prefix.rstrip("/") + "/")


def routed(rule, url):
    host = host_of(url)
    return host is not None and host == host_of(rule["host"]) and under(urlsplit(url).path, rule.get("pathPrefix", "/"))


def match_rule(rules, method, url):
    for rule in rules:
        if rule["kind"] == "route":
            if routed(rule, url):
                return rule
        elif rule["method"].upper() == method.upper() and same_address(rule["url"], url):
            return rule
    return None


def patched(body, passages):
    """The body with every passage swapped, or None when any `before` is not
    found exactly once, or two passages cover the same text."""
    spans = []
    for passage in passages:
        start = body.find(passage["before"])
        if start == -1 or body.find(passage["before"], start + 1) != -1:
            return None
        spans.append((start, start + len(passage["before"]), passage["after"]))
    spans.sort()
    pieces = []
    at = 0
    for start, end, after in spans:
        if start < at:
            return None
        pieces.append(body[at:start])
        pieces.append(after)
        at = end
    pieces.append(body[at:])
    return "".join(pieces)


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for text in sys.stdin:
        if not text.strip():
            continue
        q = json.loads(text)
        if q["ask"] == "match":
            found = match_rule(q["rules"], q["method"], q["url"])
            answer = found["id"] if found else None
        else:
            answer = patched(q["body"], q["passages"])
        sys.stdout.write(json.dumps(answer, ensure_ascii=False) + "\n")
