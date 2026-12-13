"""A message's headers as the network record keeps them (addon.py asks it).

Repeated names are joined as HTTP joins them, the order kept, and every
value that is a credential is written as a marker -- cookies always, the
rest in a run's record only (`credentials`): a brand discovery attempt's
recorder reads a call's Authorization header to see the key was sent, and
masks it itself (attempt-masking.ts).

- `Cookie` and `Set-Cookie`: each cookie's value, names and attributes kept.
  A session the product issues is a credential the run's secret marker is
  never told.
- `Authorization` and `Proxy-Authorization`: what follows the scheme, the
  scheme kept, so the record still says how the request signed in. A value
  with no scheme is a key sent bare, and is marked whole; a scheme word alone
  (`Bearer`, as a page sends before sign-in) carries nothing. A token the
  agent got from the product, or a key it created there, is never one the
  marker was told.
- `X-Api-Key` and `Api-Key`: the value whole.

The one value kept is the test key's placeholder, which the agent was handed
in place of the key: it is worth nothing, and the record says the request
was sent with it.

Run as a script, it reads one JSON object per line on stdin --
`{"headers": [[name, value], ...], "placeholder": "...", "credentials": true}`
-- and writes the
headers as recorded, one JSON object per line. Its test drives it that way.
"""

import base64
import json
import sys

MARKER = "[argus-secret]"

# What an Authorization value can begin with that is a scheme, not a key
# (seen_credentials.py reads the same words).
SCHEME_WORDS = {"bearer", "basic", "token"}

SCHEMED_CREDENTIAL_HEADERS = ("authorization", "proxy-authorization")
KEY_HEADERS = ("x-api-key", "api-key")


def placeholder_forms(placeholder):
    """The forms the placeholder is sent in: as itself, and as the Basic
    credential base64(<placeholder>:)."""
    if placeholder is None:
        return set()
    return {placeholder, base64.b64encode(f"{placeholder}:".encode()).decode("ascii")}


def marked_cookie(pair):
    name, equals, _ = pair.partition("=")
    return f"{name}{equals}{MARKER}" if equals else pair


def marked_cookies(key, text):
    if key == "cookie":
        return ";".join(marked_cookie(pair) for pair in text.split(";"))
    # In Set-Cookie only the first pair is the cookie; the rest are attributes.
    first, semicolon, attributes = text.partition(";")
    return marked_cookie(first) + semicolon + attributes


def marked_credential(text, kept):
    scheme, space, rest = text.strip().partition(" ")
    if not space:
        if scheme.lower() in SCHEME_WORDS or scheme in kept:
            return text
        return MARKER
    credential = rest.strip()
    if not credential or credential in kept:
        return text
    return f"{scheme} {MARKER}"


def recorded_headers(pairs, credentials, placeholder=None, placeholders=None):
    """`pairs` of (name, value) as the record keeps them; with `credentials`,
    the credential headers marked as well as the cookies."""
    kept = placeholder_forms(placeholder)
    if placeholders is not None:
        for item in placeholders:
            kept.update(placeholder_forms(item))
    joined = {}
    for name, text in pairs:
        key = name.lower()
        if key in ("cookie", "set-cookie"):
            text = marked_cookies(key, text)
        elif credentials and key in SCHEMED_CREDENTIAL_HEADERS:
            text = marked_credential(text, kept)
        elif credentials and key in KEY_HEADERS and text.strip() not in kept:
            text = MARKER
        joined[key] = f"{joined[key]}, {text}" if key in joined else text
    return joined


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        if not line.strip():
            continue
        message = json.loads(line)
        out = recorded_headers(message["headers"], message["credentials"], message.get("placeholder"))
        sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
