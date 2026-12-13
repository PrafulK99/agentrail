# Pinned public metadata profiles

The parent `lock.json` records primary URLs, exact source hashes, licenses and
executable-validator hashes. No source, schema or version is resolved at runtime.
Checks are authored bounded public-metadata profiles, not full protocol conformance.

- DNS-AID: IETF draft-mozleywilliams-dnsop-dnsaid-02. The RFC9460 wire consumer
  uses retained full packets and RDATA offsets, validates ordered/mandatory SVCB
  parameters and alias targets, and distinguishes NXDOMAIN from resolver failure.
  Draft02 explicitly defers numeric assignments for its new keys. Those semantics,
  TXT encodings, DNS-SD follow-on discovery and authenticated DNS trust stay unknown.
- Web Bot Auth: draft-ietf-webbotauth-httpsig-protocol-00, including its directory
  format. The older separate directory draft is not blended into this grammar.
  Advertised HTTPS directories require the specified media type. The supported
  public key subset is Ed25519, P-256 and P-384 with corresponding HTTP Signature
  algorithm names, coordinate lengths and optional validity times. No signatures
  are generated/verified; key bytes alone establish no identity or trust.
- Content Signals: Cloudflare documentation commit
  `3dcb728cb29f4239e08ba894f0a40650d51ba4f6`, CC-BY-4.0. The authored declaration
  parser follows the published comma-separated search/ai-input/ai-train yes/no
  policy; omission expresses no preference. Original policy reference:
  https://blog.cloudflare.com/content-signals-policy/ (policy released CC0).
  The exact public article response bytes negotiated with `Accept: text/markdown`
  are pinned by SHA-256 and representation metadata (2026-09-11 snapshot).
  Agent-specific robots policy precedence remains unsupported; it cannot be
  called a global conflict. Training permission has no score effect. Cloudflare's documentation license
  is retained; no blog prose is copied into the package.
- x402: core v2 and HTTP transport at `04c750e32e2c4dce658289a901710fd721e5d1a9`.
  The source calls extensions JSON Schema objects without selecting a dialect.
  `agentrail-x402-extension-subset-v1` is an explicit Agentrail subset, also used for
  absent `$schema`: an object, properties with primitive string/boolean/number/
  integer types, required, boolean additionalProperties, title and description.
  Explicit 2020-12 uses this same subset, not full dialect conformance. Unknown
  dialects/keywords, nested schemas, regex and references stay unverified. No
  publisher schema is compiled, fetched or executed. Core, schema-form and
  extension-instance assertions are separate. JSON/header/tree limits apply.
- MPP: paymentauth.org auth and discovery draft-01 snapshots. The challenge
  profile checks required auth-params and canonical unpadded base64url JSON.
  Discovery checks declared OpenAPI payment offers and 402 responses. Method
  request schemas, challenge binding, credentials, expiry acceptance and
  settlement are not validated. Unknown intents/parameters stay unverified.
- UCP: exact `v2026-08-25` release `cd78fb38e819de77d9b527d110476eccb876f1bd`.
  All10 transitively referenced profile schemas are local, unmodified upstream
  bytes beside formatting-equivalent runtime copies. Ajv2020 validates the
  business-profile definition. Empty registries are valid. Captured declared
  schema references undergo bounded schema-form inspection. Older linked profile
  versions are checked for declared identity but remain unsupported profiles.
- ACP: `2026-01-30` OpenAPI and checkout schema bytes at
  `7fdd78df677a94dce04c770644b0fbbb1401272b`, Apache-2.0. The evaluator validates
  the captured OpenAPI description and its five named checkout operation
  declarations. The retained schema bundle is normative reviewer reference;
  no checkout instance is created or validated. No mandatory well-known ACP
  location is invented. Full business/transaction conformance is unverified.

IETF/MPP draft text is not vendored; those authored validators cite the exact
source-byte hashes under the IETF Trust terms in the source headers. Copied UCP,
x402 and ACP licensing notices are retained here. JSON fixtures are synthetic,
not observations of a deployed provider or customer.
