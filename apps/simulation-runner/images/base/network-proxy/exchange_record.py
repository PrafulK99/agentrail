"""What the network record keeps of one exchange (addon.py writes it).

Headers and bodies are kept only on the product's hosts: the proxy input's
`productHosts`, the hosts the workflow's steps and signals name and the
product's API, web app and MCP servers serve. Judging reads a body only of
requests it matches to those steps, and the response of a request that
failed, on any host. So on every other host an exchange keeps its method,
URL, status, timing and each body's size as `bodyBytes`; a response whose
status is 400 or above keeps its body too. Hosts are matched by
site_hosts.py, the shared site rule's twin: the host in lower case without
its port, `*` among the hosts keeps everything, as a step naming `*`
matches every host, and `*.acme.com` keeps acme.com and every host under
it, as the discovery recorder passes a product's sub-domains.

A browser upload (`POST …/ingest/browser`) off the product's hosts, where the
tag sends its events to Agentrail's collector, keeps a receipt in place of its
body: the ids of the events it carried, `{"events":[{"id":…}]}`, and nothing
else of it. Run truth claims each of those events by its id
(agentrail/apps/api/src/modules/journey-run-truth/record.ts); the rest of an upload is a
visitor's page and is never read.

The browser's own downloads were most of a run's record before this
(measured 2026-11-08: 12.8 MB of a 15.0 MB network.jsonl was one Chromium
update from gvt1.com).

Run as a program, it reads a stored network.jsonl on stdin, the runner's
`{seq, t, phase, event}` lines, and writes what this rule keeps of it, so an
earlier capture can be measured against it:

    python3 -E -s exchange_record.py <product host>... < network.jsonl

(-E -s, not -I: -I leaves this file's folder off the import path, and it
imports site_hosts.py beside it.)
"""

import base64
import json
import re
import sys
from urllib.parse import urlsplit

from site_hosts import host_of, on_hosts

KEPT_ON_FAILURE = 400
BROWSER_UPLOAD_PATH = re.compile(r"/ingest/browser/?$")


def stored_size(message):
    """Bytes of a body as the addon stored it: base64 by what it decodes to."""
    if "body" not in message:
        return 0
    if message.get("bodyEncoding") == "base64":
        return len(base64.b64decode(message["body"]))
    return len(message["body"].encode("utf-8"))


def sized(message, keep_body):
    """The message without its headers, and without its body unless kept;
    a body left out is said by its size."""
    kept = {name: value for name, value in message.items() if name != "headers"}
    if keep_body or "body" not in message:
        return kept
    size = stored_size(message)
    del kept["body"]
    kept.pop("bodyEncoding", None)
    return {**kept, "bodyBytes": size}


def upload_receipt(request):
    """The event ids a browser upload carried, as the body the record keeps
    for it; None for any other request, and for an upload whose body names
    no events."""
    if request.get("method") != "POST" or "body" not in request:
        return None
    if not BROWSER_UPLOAD_PATH.search(urlsplit(request["url"]).path):
        return None
    try:
        if request.get("bodyEncoding") == "base64":
            upload = json.loads(base64.b64decode(request["body"]).decode("utf-8"))
        else:
            upload = json.loads(request["body"])
    except ValueError:
        # Not JSON, or not text: no upload the collector reads, and no ids.
        return None
    events = upload.get("events") if isinstance(upload, dict) else None
    if not isinstance(events, list):
        return None
    ids = [
        event["id"]
        for event in events
        if isinstance(event, dict) and isinstance(event.get("id"), str) and event["id"]
    ]
    return json.dumps({"events": [{"id": id} for id in ids]}, separators=(",", ":"))


def recorded(line, product_hosts):
    """The exchange line as the record keeps it: whole on a product host,
    else without headers and with only a failed response's body, and a
    browser upload with only its event ids."""
    if on_hosts(host_of(line["request"]["url"]), product_hosts):
        return line
    trimmed = {**line, "request": sized(line["request"], keep_body=False)}
    receipt = upload_receipt(line["request"])
    if receipt is not None:
        trimmed["request"]["body"] = receipt
    if "response" in line:
        response = line["response"]
        trimmed["response"] = sized(response, keep_body=response["status"] >= KEPT_ON_FAILURE)
    return trimmed


def replay(lines, product_hosts):
    for text in lines:
        if not text.strip():
            continue
        envelope = json.loads(text)
        event = envelope.get("event")
        if isinstance(event, dict) and event.get("type") == "exchange":
            envelope = {**envelope, "event": recorded(event, product_hosts)}
        yield json.dumps(envelope, separators=(",", ":"), ensure_ascii=False)


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for out in replay(sys.stdin, sys.argv[1:]):
        sys.stdout.write(out + "\n")
