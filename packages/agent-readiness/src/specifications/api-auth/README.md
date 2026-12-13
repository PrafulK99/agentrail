# API/auth offline validation sources

Captured 10 September 2026. `sources.json` records exact source URLs and SHA-256
digests for every unmodified OpenAPI schema (`.json.upstream`) and the Apache-2.0 license.
Formatted runtime `.json` copies have separate digests and an enforced parsed
equivalence test; the formatting does not alter upstream schemas.
The official [schema index](https://spec.openapis.org/oas/) is the revision
source. These bytes are development inputs; evaluation never retrieves URLs.

Swagger 2.0 uses the 2017-08-27 draft-04 schema; OpenAPI 3.0 uses 2024-10-18.
OpenAPI 3.1 and 3.2 use their separate 2025-11-23 document/schema-base snapshots,
with dialect/meta revisions 2024-11-10 and 2025-09-17 respectively. JSON Schema
2020-12/draft-04 metas are locally bundled with pinned Ajv 8.20.0 and
ajv-draft-04 1.0.0 (MIT); ajv-formats 3.0.1 is MIT. The workspace lockfile pins
package integrity. YAML 2.9.0 (ISC) is the bounded JSON/YAML parser. GraphQL
16.13.1 (MIT) supplies September 2025 schema introspection, including OneOf
inputs, schema construction, and semantic validation. CommonMark parsing
reuses mdast-util-from-markdown 2.0.3 (MIT).

## `agentrail-oas-static-slots-v1` compatibility profile

Ajv documents that dynamic anchors must be at a schema resource root:
[combining schemas](https://ajv.js.org/guide/combining-schemas.html),
[upstream issue 1745](https://github.com/ajv-validator/ajv/issues/1745).
The official schema-base instead puts its overriding anchor below the root.
Direct Ajv application rejects legal Schema Objects as unevaluated properties.

The consumer preserves original bytes and derives only the official document
schema's exact `{"$dynamicRef":"#meta"}` Schema Object slots as static
references to that version's pinned dialect. A validation keyword enforces
schema-base's exact `$schema` restriction in those Schema Objects and their
standard nested subschema locations. The top-level `jsonSchemaDialect`
restriction is checked separately. Literal `default`, `example`, `examples`,
`const`, and `enum` data are not treated as subschemas. This is a versioned,
bounded compatibility profile, not general support for arbitrary dynamic
scope. Captured documents are validation data; they never enter the shared
meta-schema registry. External document resolution is local to one inspection.

The corpus covers both versions' recursive, boolean, inline, and malformed
nested schemas, dialect restrictions, and literal examples. Custom dialects,
resource-relative `$id`/anchor/dynamic-reference scopes, excessive traversal,
and unobserved required references remain unverified. JSON Pointer references,
including recursive references, resolve only against the captured graph.

Reference discovery shares an explicit schema-location model with the dialect
check: core/applicator/unevaluated/content subschemas (including `contentSchema`)
and the `definitions`/`dependencies` compatibility locations retained by the
pinned 2020-12 root meta-schema. Schema annotations and Example Object `value`
are literal data. Component/property/response names such as `default`, `example`,
and `x-*` do not suppress references. Example Object maps may contain actual
Reference Objects. External targets inherit their referring object context;
collection reinspects versioned roots against captured targets rather than
scanning standalone external bodies without context.

For modern Schema Objects, reference targets and traversed siblings retain
separate original URL bases and form an `allOf` only for structural validation.
This does not claim general semantic equivalence or perform instance validation.
Older Reference Object siblings are ignored. For the
[3.1.2](https://spec.openapis.org/oas/v3.1.2.html#path-item-object) and
[3.2.0](https://spec.openapis.org/oas/v3.2.0.html#path-item-object) Path Item
contracts, disjoint sibling fields are inspected and overlapping source/target
fields remain unverified because their behavior is undefined.

## Semantic sources

- [GraphQL September 2025](https://spec.graphql.org/September2025/) (OWFa 1.0).
- [RFC 9727](https://www.rfc-editor.org/rfc/rfc9727.html) with
  [RFC 9264](https://www.rfc-editor.org/rfc/rfc9264.html): Linkset JSON;
  `profile` is recommended, not mandatory. Relative references use retained
  HTTP response context. Catalog links are retained independently of whether
  their relation authorizes bounded metadata expansion.
- [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414.html): OAuth metadata and
  pathful issuer well-known insertion; issuer equality is exact. Documentation,
  policy, and terms URLs permit HTTP; endpoint fields have separate HTTPS rules.
  Present `none` signing algorithms fail even when JWT methods do not require
  the corresponding algorithm list.
- [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728.html): resource well-known
  insertion including query, exact resource identity, multi-scheme challenges.
  Signed metadata is structurally inspected; signature/trust remains unverified.
- [WorkOS Auth.md](https://workos.com/auth-md/docs/auth-md), observed
  2026-09-10: fenced HTTP/JSON instructions are inert templates. Only explicit
  values are compared with captured authority. Prose coverage is heuristic.

RFC rules are independently implemented; no RFC code component or WorkOS
content is copied. Fixtures are synthetic and contain no third-party captures.
No token, registration, claim, revocation, business-field, or mutation operation
is implemented. GraphQL's only transmitted document is fixed introspection.
