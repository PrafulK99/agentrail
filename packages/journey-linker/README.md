# Journey proofs

Core links events through trace, marker, registration and session evidence.
A shared key cannot bridge conflicting verified identities. Only a visit
cookie can continue an earlier cookie through `previousId`. MCP, CLI and
OAuth consent sessions expire after 30 minutes of inactivity. Their ids
cannot be used as either side of a rotation, including on a later run that
reopens stored journeys. Refused MCP transport diagnostics stay separate.

The journey linker uses explicit keys and verified identity checks.
It never consults caller addresses, user agents or fingerprints.
