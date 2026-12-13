"""The credentials a message's sign-in headers carry (addon.py asks it).

Whoever stores a record -- a brand discovery attempt's recorder, or a run's
runner -- replaces in it each secret it was handed. A product also issues
secrets nobody handed over: a session, a token the agent copied from a page,
a key it created. The proxy sees those the moment they are used, and writes
each one down where only the storer reads it: to the descriptor
`ARGUS_SECRETS_FD` for a discovery attempt, to the file at the proxy input's
`seenSecretsFile` for a run, which only the proxy container mounts. Nothing
is written to the network record that was not written before.

- `Authorization` and `Proxy-Authorization`: what follows the scheme, or the
  whole value when it has no scheme, since some APIs take a key bare. A
  scheme word alone (`Bearer`,
  `Basic`, `Token` with nothing after it, as a page sends before sign-in) is
  no credential: a scheme word is not a secret. For `Basic`, also the login
  and the password it decodes to.
- `X-Api-Key` and `Api-Key`: the value whole.
- `Set-Cookie`: the cookie's value, only when the product marked it
  `HttpOnly`. That mark is the product saying the cookie is not for scripts,
  which is what a session is. A preference cookie's value (`dark`, `1`) is
  ordinary text, not a secret. Only from 14 bytes up, as the recorder takes
  a header's or a loaded state's cookie: a short HttpOnly one (`consent=1`)
  is a flag, and would mask every `?page=1` in the record.

The recorder masks each value by its length (attempt-masking.ts): a long
one wherever it appears, a short one only in the fields that hold it.

Run as a script, it reads one JSON list of `[name, value]` header pairs per
line on stdin and writes the credentials, one JSON list per line. Its test
drives it that way.
"""

import base64
import binascii
import json
import sys

# A cookie shorter than this is a flag, not a session: the secret marker's
# shortest form (`SHORTEST_GLOBAL_BYTES`, @agentrail/simulation-tokens).
SHORTEST_COOKIE_BYTES = 14

# What an Authorization value can begin with that is a scheme, not a key.
SCHEME_WORDS = {"bearer", "basic", "token"}


def authorization_credentials(value):
    scheme, space, rest = value.strip().partition(" ")
    if not space:
        return [scheme] if scheme and scheme.lower() not in SCHEME_WORDS else []
    credential = rest.strip()
    if not credential:
        return []
    found = [credential]
    if scheme.lower() == "basic":
        try:
            decoded = base64.b64decode(credential, validate=True).decode("utf-8")
        except (binascii.Error, UnicodeDecodeError):
            return found
        login, _, password = decoded.partition(":")
        found.extend(part for part in (login, password) if part)
    return found


def http_only_cookie(value):
    first, _, attributes = value.partition(";")
    if not any(part.strip().lower() == "httponly" for part in attributes.split(";")):
        return []
    _, equals, cookie = first.partition("=")
    cookie = cookie.strip()
    if not equals or len(cookie.encode("utf-8")) < SHORTEST_COOKIE_BYTES:
        return []
    return [cookie]


def credentials_in(headers):
    """Every credential in a message's headers, in order, each once."""
    found = []
    for name, value in headers:
        key = name.lower()
        if key in ("authorization", "proxy-authorization"):
            found.extend(authorization_credentials(value))
        elif key in ("x-api-key", "api-key"):
            found.extend([value.strip()] if value.strip() else [])
        elif key == "set-cookie":
            found.extend(http_only_cookie(value))
    return list(dict.fromkeys(found))


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for text in sys.stdin:
        if not text.strip():
            continue
        sys.stdout.write(json.dumps(credentials_in(json.loads(text)), ensure_ascii=False) + "\n")
