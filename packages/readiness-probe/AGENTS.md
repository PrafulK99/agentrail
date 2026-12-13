# Readiness probe

Open source (Apache-2.0). Reads a site the way agents do (plain fetch, a real
Chrome with JavaScript off and on, the metadata files agents read, the
read-only probes, an MCP handshake, a DNS-AID query) and records what it saw
as observations the readiness engine scores. ESLint fences it to the
engine, the readiness contracts and config: nothing of the hosted product.
The hosted collector wraps it, and so does `agentrail check` on someone's
own machine.

```
src/index.ts             the public entry
src/collect.ts           collectSite: one scan into memory, the bundle scoreScan reads
src/audit.ts             four stages: essentials (entry pages every way, MCP handshake), root files and metadata, the probes, then pages
src/crawl.ts             the in-scope crawl, pages in parallel; obeys the robots group the User-Agent policy names
src/http-client.ts       every HTTP request: fetch, redirects by hand, the User-Agent it sends
src/binary-sniff.ts      WHATWG resource-header binary sniffing for untyped page responses
src/probes.ts            the read-only probes (GET and OPTIONS only): API calls, sign-in hints, NLWeb, ACP, agent_auth, sign-up paths, MCP App view pages
src/user-agents.ts       UserAgentPolicy: honest (the default) or emulated agents (`emulatedUserAgents`)
src/url-policy.ts        UrlPolicy: hostedUrlPolicy, localUrlPolicy({ primaryTarget }); canonicalUrl
src/network.ts           guardedNetwork: the URL policy at the socket on the HTTP path, for a local scan (no firewall behind it)
src/dns-client.ts        raw SVCB/TXT queries for DNS-AID
src/crawl-scope.ts       what is inside the URLs the scan was given, where their entry pages land, and same-company hosts
src/redaction.ts         what of a response may be kept as evidence
src/payment-headers.ts   which payment-required and payment challenge headers may be kept: public fields only
src/protocols/*          metadata crawl, MCP, GraphQL introspection
src/browser/*            one Chrome per scan (playwright-core loaded only then), two fresh contexts per page, WebMCP observer; hosted scans only
src/types.ts             the collection context; HTTP, page-load and DNS timeouts
src/errors.ts            the probe's errors; a SiteFailureError is recorded against the site, not the scan
```

## Rules no machine can check

- The probe records; it never scores or interprets. Every read is an
  ordinary observation, told apart by its request (URL, `accept`,
  `user-agent`, MCP method) and, for protocol/metadata and skill-artifact
  reads, its structured metadata in `payload`.
- Who it says it is comes from the context's `UserAgentPolicy`, never a
  constant. The default names the probe (`Agentrail-Readiness/<version>`)
  on every request and never asks as an agent, so the agent checks have no
  read and leave the score. `emulatedUserAgents` is the scoring model's
  set: pages as a normal browser, robots.txt, files, probes and MCP as
  ChatGPT-User, and the entry page and docs root asked again as each agent
  in `AGENT_USER_AGENTS`, each string cited from its company's page.
- Where it may go comes from the context's `UrlPolicy`, checked on the URL
  before every read and on every redirect hop, and on every address a
  hostname resolves to. A local scan of a public site is held to the hosted
  policy, so a site cannot steer it into the user's own network. Link-local
  and cloud metadata addresses are refused under every policy. A local scan
  (`urlPolicy.mode === 'local'`) has no firewall behind it, so it reads over
  `guardedNetwork`, which checks again at the socket: `collectSite` defaults
  to it and refuses any other network, `productionNetwork` included.
- `guardedNetwork` covers the HTTP path (every request made from Node) only.
  Chrome resolves and connects for itself, so browser rendering is hosted
  only: `createRenderer` refuses a local URL policy until Chrome's traffic
  goes through the same check at the socket.
- `playwright-core` is an optional peer dependency, imported only in
  `src/browser/launch.ts` when Chrome starts. Nothing on the HTTP-only path
  imports it, even for a type that survives compilation.
- The probes change nothing on a site: only `GET` and `OPTIONS`, no
  credentials and no body, and MCP's read methods. A probe the method
  describes as a write (ACP's confirming POST) is never sent.
- No limits on how much a scan reads: the time budget and the per-request
  timeouts are the only bounds (`BodyRead` in `src/http-client.ts` says
  what a URL is read for). Parsing keeps only the limits the product chose.
  Adding a cap is a product decision.
- `src/protocols/mcp.ts` is bound to its specification sources in
  the readiness engine's `src/specifications/lock.json`: changing it
  changes its hash there.
- Nothing here names the hosted product: no Sentry issue, private path or
  environment variable in code, comments or tests, and no third-party site's
  scan score. A comment may say how a public site behaves, as the reason for
  the code beside it. Tests serve synthetic sites; the captured real sites
  replay in a separate suite outside this package.

## Before handing back

Run `typecheck`, `lint` and `test` for this package, then the tests of
whatever wraps it in this repository: the hosted collector's, which replay
captured sites through it, or the CLI's, which scan local mock sites.
