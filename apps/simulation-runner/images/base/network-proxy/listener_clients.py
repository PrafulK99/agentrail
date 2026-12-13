"""Which client an exchange line names (addon.py asks it).

A run's agent and browser are two containers, so the address each sends from
tells them apart, and judging reads a request as the browser's when its
`client` is the address in `browser/address.txt`. A brand discovery attempt
runs both on one machine: every request comes from 127.0.0.1. There the
proxy listens once for the shell and once for the browser, and the proxy
input's `listenerClients` names the client to write for a listener, by the
listener's full spec:

    {"regular@127.0.0.1:8082": "browser"}

A listener the map does not name, and every listener of a run, which sets no
map, writes the sender's address as before.

Run as a script, it reads one JSON question per line on stdin,
`{"listenerClients": {...}, "listener": "...", "peer": "..."}`, and writes
the client, one JSON string per line. Its test drives it that way.
"""

import json
import sys


def client_of(listener_clients, listener, peer):
    return listener_clients.get(listener, peer)


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for text in sys.stdin:
        if not text.strip():
            continue
        q = json.loads(text)
        answer = client_of(q["listenerClients"], q["listener"], q["peer"])
        sys.stdout.write(json.dumps(answer, ensure_ascii=False) + "\n")
