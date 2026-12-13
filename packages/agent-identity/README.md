# Agent identity

Agentrail uses this package for names shared across the API and the capture
contract. A verified OAuth client takes priority over a self-reported MCP
client name. For example, a verified Codex request still counts as Codex
when the caller labels itself `probe`.

Web Bot Auth verification for additional signers is opt-in. A verified
signature from the exact host `muse.ai` identifies Muse. A subdomain or an
unsigned browser request provides no such proof. Plain browser traffic from
Muse or Instinct can look the same as an ordinary browser, so Agentrail
leaves the product name unknown without identifying evidence.

The SDK contract lists the default key directories and the opt-in signers
separately. Recognizing a signer in this package does not enable directory
fetches in deployed SDKs.

Raw crawler filtering applies only to anonymous HTTP and edge visits.
A tool call, signed-in person, registration, CLI, verified signature,
connected trace, or returned session keeps the event eligible for linking.
Legacy edge sessions with no rotation or provenance still count as minted
on that request.
