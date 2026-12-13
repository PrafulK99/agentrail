# Public agent-interface validation profiles

`../lock.json` records the exact retrieved normative bytes, immutable source URL,
SHA-256, applicable upstream license and local schema or authored validator.
For authored validators the source digest pins the retrieved specification,
while `artifactSha256` independently pins the implementation. Documentation
source snapshots remain in ignored task evidence; runtime never fetches them.
Synthetic fixtures contain authored metadata, not captured customer content.

- MCP Server Card: ext-server-card `526201bbc80231daa40ffcdecfc9da4e54e5dc93`,
  experimental v1, original open JSON Schema. Cards need no primitive arrays.
  Concrete remote metadata uses Streamable HTTP; templates, required/custom
  headers and legacy SSE endpoints remain unsupported runtime profiles. Card
  identity/version disagreements are checked only against retained runtime
  discovery at the exact endpoint. Static card validity does not prove runtime.
- MCP: modelcontextprotocol/modelcontextprotocol
  `aa8ce049f089f92618340190d4ece141f663310d`, original 2025-11-25 and 2026-07-28
  `$defs` result schemas. The pinned upstream license contains both Apache-2.0
  and MIT terms during the contribution relicensing transition. No narrower
  single-license representation is claimed. Modern discovery and lists carry
  fixed per-request metadata plus version/method headers; Mcp-Name is inapplicable
  to these methods. Legacy requires initialize and initialized, with an ephemeral
  endpoint/attempt-bound anonymous session when assigned. Only capability and
  list metadata is supported; there is no whole-protocol conformance claim.
- A2A: a2aproject/A2A `6d6640c29b102f7a8d23784901351b5d2454fe71`, `a2a.proto`
  is normative. `a2a-card.json` is Agentrail's authored protobuf-JSON structural
  translation of the 21 public-card reachable message types, lowerCamelCase
  fields, required annotations, repeated/map fields, security oneof and the
  OAuthFlows at-most-one non-null selection (absent/null means unset).
  Only interface protocol version 1.0 is supported. Core binding metadata and
  security references are checked; gRPC services, signatures, authenticated
  extended cards and task operations are not invoked or certified.
- Agent Skills: agentskills/agentskills
  `69ef37e9424c0a7ea9dd2293b559e43ec8176379`, CC-BY-4.0 specification, authored
  YAML-core frontmatter and package-path validator. Published SKILL.md links
  are read once; referenced packages/scripts are never downloaded or executed.
- WebMCP: webmachinelearning/webmcp
  `97da8f515427594c856307e3476c0a0db9698fbb`, 9 September 2026 draft,
  W3C Software and Document License 2023. Authored structural consumer of browser
  payload v2 and Chrome for Testing 153.0.8010.36 Linux arm64. Validates actual
  retained names, descriptions, JSON Schema structure and duplicate definitions;
  does not infer rejected/historical registration calls or invoke tools.
- ARD: ards-project/ard-spec `aa3e598bb7752a9175897823234311216acfa864`, v0.91,
  original entry/manifest schema and base context. The default context is applied
  locally before entry context; namespace additions are allowed, but remote
  contexts, renamed/redefined core terms and general JSON-LD expansion remain
  unverified. The source schema's capitalized `TrustManifest` property is retained
  verbatim; the engine additionally validates the specification's lower-case
  `trustManifest` through the same pinned `$defs/TrustManifest`. Both forms
  receive identity consistency checks; unequal dual declarations fail. Representative
  queries are guidance and absence is not a structural failure. Identity checks
  compare supported HTTPS/SPIFFE hostname forms; DIDs and cryptographic trust
  verification remain unverified. Only known metadata resource media types are
  followed. `_entries._agents` captured DNS advertisements remain labeled
  unsupported discovery evidence: the draft does not supply a resolved URI wire
  mapping that this profile can safely implement. Dynamic search is never called.

Parameter schemas are bounded JSON data validated against the locally installed
2020-12 metaschema, never compiled as customer programs or resolved remotely.
Unknown schema dialects and references remain unverified. Ajv compiles only the
vendored normative schemas; captured payloads have the common tree/body ceilings.
