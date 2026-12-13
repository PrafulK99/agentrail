"""Disposable email domain matching for the simulation network proxy.

Blocks simulated agents from reaching temporary/disposable email services
(DNS, TLS SNI, and HTTP Host) so an agent cannot sign up for throwaway
inboxes on customer products.

Backed by the maintained `disposable-email-domains` PyPI package installed
alongside mitmproxy in `/opt/argus/mitmproxy`. All verified temp-mail
domains (`euploading.com`, `sharklasers.com`, `guerrillamail.com`,
`mail.tm`, `temp-mail.org`, `1secmail.com`) are included in
`disposable-email-domains==0.0.298`; `agentmail.to` is never included.
"""

from __future__ import annotations

from disposable_email_domains import blocklist

DISPOSABLE_DOMAINS: frozenset[str] = frozenset(blocklist)


def is_disposable_domain(host: str | None) -> bool:
    """Whether `host` (or any parent domain suffix) is a disposable email domain."""
    if not host:
        return False
    normalized = host.strip().lower().rstrip(".")
    if not normalized:
        return False
    candidate = normalized
    while True:
        if candidate in DISPOSABLE_DOMAINS:
            return True
        dot = candidate.find(".")
        if dot == -1:
            return False
        candidate = candidate[dot + 1 :]
