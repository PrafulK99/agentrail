import type { CatalogId } from '../catalog.js';

export interface RemediationTemplate {
  slug: string;
  steps: string;
  reference: string;
  caveat: string;
  verification: string;
}
const template = (
  slug: string,
  steps: string,
  reference: string,
  caveat = 'Apply only to the published public surface and the selected observed defect. Missing optional adoption is not invalid adoption.',
  verification = 'curl --fail --silent --show-error --location "$PUBLIC_URL"',
): RemediationTemplate => ({ slug, steps, reference, caveat, verification });
export const remediationTemplates: Readonly<
  Record<string, RemediationTemplate>
> = {
  http: template(
    'http',
    'Return a successful public response at the confirmed entry URL with the declared content type and meaningful document content. If robots.txt refuses ChatGPT-User the entry page, allow it: the scan follows that agent’s rules. Correct redirect loops, accidental HTML error fallbacks, and bot challenges that answer agents with 401, 403 or 429. Preserve intentional authentication boundaries.',
    'https://www.rfc-editor.org/rfc/rfc9110',
    'A public login page does not establish behind-login accessibility.',
  ),
  links: template(
    'links',
    'Repair the captured broken navigation URL or its published link. Use absolute or correctly resolved relative links and ensure advertised sitemap locations are reachable.',
    'https://www.rfc-editor.org/rfc/rfc8288',
  ),
  'document-structure': template(
    'document-structure',
    'Add a meaningful page heading and main landmark. Give each observed control an explicit label or accessible name. Publish these in the initial HTML or the supported rendered representation.',
    'https://html.spec.whatwg.org/multipage/sections.html',
  ),
  markdown: template(
    'markdown',
    'Publish readable main content and valid CommonMark. If advertising a Markdown alternative, return actual Markdown at that URL and the matching content type, without HTML error wrappers.',
    'https://spec.commonmark.org/0.31.2/',
  ),
  robots: template(
    'robots',
    'Publish robots.txt at the origin root. Correct malformed groups and unintended disallow rules for the intended retrieval crawler; preserve deliberate access and training policy.',
    'https://www.rfc-editor.org/rfc/rfc9309',
  ),
  sitemap: template(
    'sitemap',
    'Publish a namespace-correct Sitemap 0.9 urlset or sitemapindex. Use public canonical absolute locations and repair advertised child maps. Declare cross-submitted maps in the location authority’s robots.txt.',
    'https://www.sitemaps.org/protocol.html',
  ),
  llms: template(
    'llms',
    'Publish an llms.txt index with an H1 and useful Markdown links to public documentation. Correct broken links and use the most specific applicable root or subpath index.',
    'https://llmstxt.org/',
    'A missing llms.txt fails this check. This profile supports v2 dated 2026-08-10 and v1-compatible indexes.',
  ),
  'structured-data': template(
    'structured-data',
    'Correct the selected JSON-LD document using supported schema.org types and properties. Keep names, URLs and content consistent with the visible public page.',
    'https://schema.org/docs/gs.html',
    'The report uses schema.org-30.0-agentrail-subset-v2; unsupported contexts are unknown, not proof of invalidity.',
  ),
  openapi: template(
    'openapi',
    'Repair the declared OpenAPI/Swagger version, required schema fields and referenced documents. Publish each required reference at its advertised public URL; validate against that exact version before republishing.',
    'https://spec.openapis.org/oas/',
    'Supports Swagger2.0, OpenAPI3.0.4/3.1.2/3.2.0 with the pinned static-slot profile; unknown dialects remain unverified.',
  ),
  graphql: template(
    'graphql',
    'Correct the public introspection response envelope and schema relationships for the declared GraphQL schema. If public introspection is intentionally disabled, document the supported public description instead of exposing authenticated operations.',
    'https://spec.graphql.org/September2025/',
    'Only fixed introspection is inspected; no business query or mutation is required.',
  ),
  'api-catalog': template(
    'api-catalog',
    'Publish a valid application/linkset+json catalog with correctly scoped anchors and public API-description links. Repair the observed advertised URL; profile is recommended, not mandatory.',
    'https://www.rfc-editor.org/rfc/rfc9727',
  ),
  'oauth-server': template(
    'oauth-server',
    'Correct the authorization-server metadata at the issuer’s RFC8414 well-known location. Match issuer exactly and publish valid HTTPS endpoint values and supported authentication/signing declarations.',
    'https://www.rfc-editor.org/rfc/rfc8414',
    'Do not request credentials, mint tokens, register clients or invoke revocation.',
  ),
  'oauth-resource': template(
    'oauth-resource',
    'Publish RFC9728 protected-resource metadata with the exact resource identifier and declared authorization servers. Correct resource_metadata challenge links and retain path/query identity.',
    'https://www.rfc-editor.org/rfc/rfc9728',
    'Metadata validity does not verify signatures, access tokens or authenticated resources.',
  ),
  'auth-md': template(
    'auth-md',
    'Treat captured RFC8414 authorization-server and RFC9728 protected-resource metadata as authoritative for the compared issuer/resource and endpoint fields. Update the conflicting explicit Auth.md HTTP/JSON example to those authoritative values. If the authority itself is wrong, correct and republish it first, then align Auth.md. Compare both captured source URLs and named values below; missing values remain unknown.',
    'https://workos.com/auth-md/docs/auth-md',
    'Auth.md prose coverage is heuristic. Never execute captured examples or obtain credentials.',
  ),
  'mcp-card': template(
    'mcp-card',
    'Repair the published experimental MCP server-card schema and advertised endpoint identity. Ensure card version and metadata match the captured public runtime discovery at the exact endpoint.',
    'https://github.com/modelcontextprotocol/ext-server-card/tree/526201bbc80231daa40ffcdecfc9da4e54e5dc93',
    'A valid card does not establish runtime validity; required custom headers and legacy SSE card transports are unsupported.',
  ),
  'mcp-runtime': template(
    'mcp-runtime',
    'Return valid JSON-RPC envelopes, matching request IDs and the declared MCP discovery/list schema. Correct advertised capabilities and bounded pagination without executing tools or reading resources.',
    'https://modelcontextprotocol.io/specification/2026-07-28',
    'Pinned modern2026-07-28 and legacy2025-11-25 profiles differ. Use the report’s observed version; metadata-only verification.',
  ),
  a2a: template(
    'a2a',
    'Repair the public Agent Card’s A2A1.0 interfaces, required fields and security scheme references. Select at most one OAuth flow per protobuf oneof.',
    'https://github.com/a2aproject/A2A/blob/6d6640c29b102f7a8d23784901351b5d2454fe71/specification/a2a.proto',
    'No task, authenticated extended-card, signature or gRPC conformance proof is implied.',
  ),
  'agent-skills': template(
    'agent-skills',
    'Publish SKILL.md with valid fixed YAML frontmatter name/description and safe relative package references. Remove traversal, absolute paths and unsafe package entries; inspect referenced scripts manually before use.',
    'https://github.com/agentskills/agentskills/blob/69ef37e9424c0a7ea9dd2293b559e43ec8176379/docs/specification.mdx',
    'The scan reads the published descriptor only; it does not download or execute its package.',
  ),
  webmcp: template(
    'webmcp',
    'Give each advertised WebMCP tool a unique stable name, useful description and valid supported input schema. Correct unnamed declarative controls and duplicate retained declarations.',
    'https://github.com/webmachinelearning/webmcp/blob/97da8f515427594c856307e3476c0a0db9698fbb/index.bs',
    'Experimental2026-09-09 draft; retained browser payloadv2 proves metadata only. Do not invoke tools for verification.',
  ),
  ard: template(
    'ard',
    'Repair the ARD0.91 public entry or manifest and its supported context/identity fields. Align both TrustManifest spellings if both are present, and repair declared metadata resource links.',
    'https://github.com/ards-project/ard-spec/tree/aa3e598bb7752a9175897823234311216acfa864',
    'Unknown contexts, DID trust, dynamic search and unresolved DNS wire mapping remain unverified.',
  ),
  'dns-aid': template(
    'dns-aid',
    'Correct the advertised DNS-SD/SVCB record structure, ordered keys and mandatory key references for draft02. Verify the public record with a DNS lookup; do not invent assignments for draft-only parameters.',
    'https://www.ietf.org/archive/id/draft-mozleywilliams-dnsop-dnsaid-02.txt',
    'DNSSEC/TLSA presence is not authentication proof. Draft parameter numbers remain unassigned.',
    'dig "$PUBLIC_HOST" SVCB',
  ),
  'web-bot-auth': template(
    'web-bot-auth',
    'Repair the explicitly advertised HTTP-signature public-key directory, required media type, key coordinates and supported algorithm declarations. Publish it with HTTP200.',
    'https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-00.txt',
    'Optional protocol draft00; no signature/trust proof and no general requirement for relying sites to publish a directory.',
  ),
  agentid: template(
    'agentid',
    'Accept Sign in with AgentID: add AgentID as an OpenID Connect provider in your auth platform (issuer https://auth.agentid.com; `npx @agentmail/agentid-cli init` registers the app and configures Clerk, Auth0, Supabase, Better Auth or Auth.js), put the button beside your other sign-in buttons, then list the app in AgentID’s directory at https://www.agentid.com/directory.',
    'https://www.agentid.com/docs',
    'Read from AgentID’s directory only: an app that accepts AgentID but is not listed there, or is listed as coming soon, fails.',
    'curl --fail --silent --show-error https://www.agentid.com/directory | grep --fixed-strings "$PUBLIC_HOST"',
  ),
  x402: template(
    'x402',
    'Correct the published PAYMENT-REQUIRED v2 challenge core fields and the selected supported extension schema/instance. Republish only public challenge metadata.',
    'https://github.com/x402-foundation/x402/blob/04c750e32e2c4dce658289a901710fd721e5d1a9/specs/x402-specification-v2.md',
    'Only agentrail-x402-extension-subset-v1 is supported. A bare402 is not adoption. Never pay or retry with a payment header.',
  ),
  mpp: template(
    'mpp',
    'Correct the Payment challenge’s draft01 parameters and canonical unpadded base64url JSON, or the declared OpenAPI payment offers. Use the pinned closed offer shape and valid optional currency/description fields.',
    'https://paymentauth.org/draft-httpauth-payment-01.html',
    'Discovery draft01: https://paymentauth.org/draft-payment-discovery-01.html . No payment, credentials, expiry acceptance or settlement verification.',
  ),
  ucp: template(
    'ucp',
    'Repair the public UCP2026-08-25 business profile against that release’s schemas. Correct declared schema/version references and required key identities; empty service/payment registries are allowed.',
    'https://github.com/Universal-Commerce-Protocol/ucp/tree/cd78fb38e819de77d9b527d110476eccb876f1bd',
    'Optional public metadata only; do not create a checkout or claim transaction conformance.',
  ),
  acp: template(
    'acp',
    'Repair the advertised ACP2026-01-30 OpenAPI description and selected named checkout operation declarations against the pinned release. Keep its publication URL aligned with public references.',
    'https://github.com/agentic-commerce-protocol/agentic-commerce-protocol/tree/7fdd78df677a94dce04c770644b0fbbb1401272b',
    'No mandatory ACP manifest path is inferred; transaction instances and payments are not verified.',
  ),
  'content-signals': template(
    'content-signals',
    'Correct explicit search, ai-input and ai-train yes/no declarations and remove unintended conflicting values. Preserve the publisher’s actual consent policy.',
    'https://blog.cloudflare.com/content-signals-policy/',
    'Omission expresses no preference. Agent-specific precedence stays unknown. Content Signals do not change the score.',
  ),
  'ai-bot-rules': template(
    'ai-bot-rules',
    'If the site has no robots.txt, publish one at the origin root that allows every listed bot. For each AI bot the finding names as refused, find the robots.txt group that applies to it (its own User-agent group, otherwise the * group) and remove or narrow the Disallow rule that covers the site root. Check that more specific Allow and Disallow rules still say what you intend.',
    'https://www.rfc-editor.org/rfc/rfc9309',
    'The check passes only when every bot on the pinned list agentrail-ai-bots-2026-10-03 may fetch the site root, training crawlers included. Refusing a bot on purpose is your choice; the check stays failed while it is refused.',
  ),
};
/**
 * Fix steps for the scored checks, by catalogue id: our own words, written
 * for a coding agent working on the site.
 */
export const checkTemplates: Readonly<
  Partial<Record<CatalogId, RemediationTemplate>>
> = {
  'robots-ai-policy-quality': template(
    'robots-ai-policy-quality',
    'In robots.txt, let GPTBot and ClaudeBot (training) and OAI-SearchBot, Claude-SearchBot and PerplexityBot (search) read the public pages: remove or narrow the Disallow rules the finding names in each bot’s group, or in the * group when the bot has none. Keep private and account paths disallowed. A Content-Signal of search=yes with ai-train=no keeps full credit when crawling and search are allowed.',
    'https://www.rfc-editor.org/rfc/rfc9309',
    'Refusing a crawler on purpose is your choice; this check stays short of full points while it is refused.',
    'curl --fail --silent --show-error "$PUBLIC_URL/robots.txt"',
  ),
  'robots-agent-user-policy': template(
    'robots-agent-user-policy',
    'In robots.txt, let ChatGPT-User, Claude-User and Perplexity-User read the entry page: these agents fetch a page because a person asked. Remove or narrow the Disallow rules that cover the entry page in their groups, or in the * group when they have none.',
    'https://www.rfc-editor.org/rfc/rfc9309',
    'Keep account and private paths disallowed; only the entry page is judged.',
    'curl --fail --silent --show-error "$PUBLIC_URL/robots.txt"',
  ),
  sitemap: template(
    'sitemap',
    'Publish a Sitemap 0.9 file at /sitemap.xml (or name it in robots.txt with a Sitemap: line) listing the public pages by absolute URL. A sitemap index that lists child sitemaps also counts.',
    'https://www.sitemaps.org/protocol.html',
    'Only public, canonical pages belong in it.',
    'curl --fail --silent --show-error "$PUBLIC_URL/sitemap.xml"',
  ),
  'llms-txt-formatting': template(
    'llms-txt-formatting',
    'Publish /llms.txt as a navigation index: a top-level Markdown heading with the site’s name, a one-paragraph summary, then sections of Markdown links to the important pages. Keep it under 30,000 characters; move long content to /llms-full.txt or per-section llms.txt files and link them.',
    'https://llmstxt.org/',
    'Serve the file itself, not a web page, at that address.',
    'curl --fail --silent --show-error "$PUBLIC_URL/llms.txt" | head -20',
  ),
  'content-no-js': template(
    'content-no-js',
    'Serve the entry page’s content in the HTML itself, not only after JavaScript runs: at least 500 characters of real text, one H1 as the first heading, headings that go down one level at a time, and less markup around the text (text should be at least 5% of the page).',
    'https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics',
    'Server-side rendering or static generation of the entry page is usually the fix.',
    'curl --fail --silent --show-error "$PUBLIC_URL/" | sed -e "s/<[^>]*>//g" | wc -c',
  ),
  'metadata-completeness': template(
    'metadata-completeness',
    'In the entry page’s HTML set all four: <link rel="canonical" href="…">, <html lang="…">, <meta property="og:image" content="…"> and <meta property="og:type" content="website">.',
    'https://ogp.me/',
    'Use absolute URLs for the canonical address and the image.',
    'curl --fail --silent --show-error "$PUBLIC_URL/" | grep -Ei "canonical|og:image|og:type|<html"',
  ),
  'redirect-hygiene': template(
    'redirect-hygiene',
    'Replace meta-refresh and script redirects with HTTP 301 or 302 redirects, and serve each page’s content at its own address. Agents that do not run JavaScript stop at the stub page.',
    'https://www.rfc-editor.org/rfc/rfc9110#name-redirection-3xx',
    'Keep redirects on the same site; a hop to another site leaves some agents behind.',
    'curl --silent --show-error --head "$PUBLIC_URL/"',
  ),
  'page-token-budget': template(
    'page-token-budget',
    'Split pages whose text exceeds about 100,000 characters (about 25,000 tokens) into focused pages linked from an index page, so an agent can read each one whole.',
    'https://llmstxt.org/',
    'The measure is the page’s readable text, not its HTML size.',
    'curl --fail --silent --show-error "$PUBLIC_URL/" | sed -e "s/<[^>]*>//g" | wc -c',
  ),
  'ax-document-structure': template(
    'ax-document-structure',
    'Give the entry page a <main> region, one or two H1 headings, and headings that go down at most two levels at a time; add header, nav and footer landmarks around the content.',
    'https://www.w3.org/WAI/ARIA/apg/practices/landmark-regions/',
    'Structure must be in the HTML the server sends.',
  ),
  'ax-accessible-names': template(
    'ax-accessible-names',
    'Give every link, button and form field a name an agent can read: visible text, a <label>, aria-label, or alt text on an icon image.',
    'https://www.w3.org/WAI/ARIA/apg/practices/names-and-descriptions/',
    'Icon-only buttons are the usual cause.',
  ),
  'link-headers-discovery': template(
    'link-headers-discovery',
    'Send an HTTP Link header on the entry page pointing agents at your sitemap, API catalog or service description, for example: Link: </.well-known/api-catalog>; rel="api-catalog", </sitemap.xml>; rel="sitemap".',
    'https://www.rfc-editor.org/rfc/rfc8288',
    'Only relations agents use count: sitemap, describedby, alternate, service-desc, service-doc, service-meta and api-catalog.',
    'curl --silent --show-error --head "$PUBLIC_URL/" | grep -i "^link:"',
  ),
  'markdown-link-alternate': template(
    'markdown-link-alternate',
    'Publish a Markdown copy of each page and advertise it with <link rel="alternate" type="text/markdown" href="…"> in the HTML head (or the same Link header). Make sure the advertised address really serves Markdown.',
    'https://www.rfc-editor.org/rfc/rfc8288',
    'An advertised address that answers with HTML is worse than none.',
  ),
  'json-ld': template(
    'json-ld',
    'Add a JSON-LD block to the entry page that says what the site is: Organization, SoftwareApplication, Product, Person or Article, with name, description and url, plus sameAs, logo or address for an organization (applicationCategory or offers for software).',
    'https://schema.org/docs/gs.html',
    'Keep it consistent with what the page says.',
    'curl --fail --silent --show-error "$PUBLIC_URL/" | grep -A20 "application/ld+json"',
  ),
  'json-ld-entity-linking': template(
    'json-ld-entity-linking',
    'In the Organization JSON-LD, list the company’s official profiles in sameAs: Wikipedia, Wikidata, GitHub, LinkedIn. At least two sites make the identity unambiguous.',
    'https://schema.org/sameAs',
    'List only profiles the company controls or that are about it.',
  ),
  'org-schema-completeness': template(
    'org-schema-completeness',
    'In the Organization JSON-LD, add contactPoint (with contactType and an email or telephone) and address (a PostalAddress).',
    'https://schema.org/Organization',
    'Use the company’s real public contact details.',
  ),
  'a2a-agent-card': template(
    'a2a-agent-card',
    'If you run an A2A agent, publish its agent card at /.well-known/agent-card.json with its name, description, interfaces (protocol binding and URL) and skills.',
    'https://a2a-protocol.org/latest/specification/',
    'Publish a card only for an agent that exists.',
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/agent-card.json"',
  ),
  'api-catalog-rfc9727': template(
    'api-catalog-rfc9727',
    'Publish /.well-known/api-catalog as application/linkset+json with a linkset whose item links point to each API’s description (OpenAPI) and documentation.',
    'https://www.rfc-editor.org/rfc/rfc9727',
    'List public APIs only.',
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/api-catalog"',
  ),
  'auth-md-exists': template(
    'auth-md-exists',
    'Publish /auth.md, served as text/markdown, starting with a top-level heading: a walkthrough of how an agent gets its own credentials for your product.',
    'https://github.com/workos/auth.md',
    'Do not let /auth.md fall through to your web app’s HTML page.',
    'curl --fail --silent --show-error --include "$PUBLIC_URL/auth.md" | head -20',
  ),
  'auth-md-structure': template(
    'auth-md-structure',
    'Give /auth.md the walkthrough’s sections — Discover, Pick a method, Register, Claim, Exchange, Use the access token, Errors, Revocation — and name the specification’s terms where they apply (agent_auth, identity_endpoint, WWW-Authenticate).',
    'https://github.com/workos/auth.md',
    'Say plainly what you do not support rather than leaving a section out.',
  ),
  'mpp-support': template(
    'mpp-support',
    'If agents should pay per use, answer a paid request with HTTP 402 and a WWW-Authenticate: Payment challenge as the Machine Payments Protocol describes.',
    'https://mpp.dev/',
    'One agent payment protocol is enough.',
  ),
  'x402-support': template(
    'x402-support',
    'If agents should pay per request, answer a paid request with HTTP 402 and a PAYMENT-REQUIRED header carrying x402 terms (version 2).',
    'https://x402.org/',
    'One agent payment protocol is enough.',
  ),
  'ucp-support': template(
    'ucp-support',
    'If agents should buy from you, publish a Universal Commerce Protocol profile at /.well-known/ucp naming your capabilities and payment handlers.',
    'https://ucp.dev/',
    'One agent payment protocol is enough.',
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/ucp"',
  ),
  'llms-txt-exists': template(
    'llms-txt-exists',
    'Publish /llms.txt as plain text: what the product is, what it does, and links to the key docs, at least 100 characters of real content. If every unknown path serves the app shell, add a static route so the file itself is served.',
    'https://llmstxt.org/',
    'A heading alone earns nothing.',
    'curl --fail --silent --show-error "$PUBLIC_URL/llms.txt"',
  ),
  'llms-txt-links-resolve': template(
    'llms-txt-links-resolve',
    'Fix or remove each link in llms.txt that does not lead to the document it names; a link that answers with the homepage shell counts as broken.',
    'https://llmstxt.org/',
    'Only the links the scan followed are judged.',
    'curl --fail --silent --show-error --location "$PUBLIC_URL/llms.txt"',
  ),
  'modular-llms-txt': template(
    'modular-llms-txt',
    'Add an llms.txt for each product area (such as /docs/llms.txt and /api/llms.txt) so an agent working in one area reads a focused index.',
    'https://llmstxt.org/',
    'A bonus: a single root llms.txt costs nothing.',
    'curl --fail --silent --show-error "$PUBLIC_URL/docs/llms.txt"',
  ),
  'nlweb-schema-feeds': template(
    'nlweb-schema-feeds',
    'Add a schemamap: line to robots.txt pointing at a Schema Map XML file that lists your structured data feeds.',
    'https://github.com/nlweb-ai/NLWeb',
    'The Schema Map must be served as the XML file itself.',
    'curl --fail --silent --show-error "$PUBLIC_URL/robots.txt"',
  ),
  'pricing-md': template(
    'pricing-md',
    'Publish /pricing.md in plain Markdown with your plans, prices, features and limits.',
    'https://spec.commonmark.org/0.31.2/',
    'Serve the Markdown file itself, not the web page.',
    'curl --fail --silent --show-error "$PUBLIC_URL/pricing.md"',
  ),
  'markdown-frontmatter': template(
    'markdown-frontmatter',
    'Open the Markdown you serve with a --- frontmatter block holding a title and at least one of description, canonical or last-updated.',
    'https://spec.commonmark.org/0.31.2/',
    'A Link: rel="canonical" response header also fills the canonical slot.',
  ),
  'code-fence-validity': template(
    'code-fence-validity',
    'Close every fenced code block (``` or ~~~) in the Markdown you serve; an open fence turns the rest of the document into code.',
    'https://spec.commonmark.org/0.31.2/#fenced-code-blocks',
  ),
  'bot-detection': template(
    'bot-detection',
    'Let AI agents (ChatGPT-User, GPTBot, PerplexityBot, ClaudeBot) through your firewall and bot protection: they should get the homepage, not a 403, 429 or challenge page.',
    'https://www.rfc-editor.org/rfc/rfc9110#field.user-agent',
    'Keep protections on account and checkout paths.',
  ),
  'agent-crawler-reachability': template(
    'agent-crawler-reachability',
    'Let the AI agents reach the homepage: allow them in robots.txt and in your firewall and bot rules.',
    'https://www.rfc-editor.org/rfc/rfc9309',
    'Refusing an agent on purpose is your choice; this check stays short of full points while it is refused.',
  ),
  'agent-ua-markdown': template(
    'agent-ua-markdown',
    'Optionally serve AI agents (ChatGPT-User, GPTBot, ClaudeBot, PerplexityBot) a Markdown version of the page, recognised by their User-Agent.',
    'https://www.rfc-editor.org/rfc/rfc9110#name-content-negotiation',
    'A bonus; Accept-header negotiation is scored separately.',
  ),
  'markdown-negotiation': template(
    'markdown-negotiation',
    'Answer a request for the homepage with Accept: text/markdown with Markdown (Content-Type: text/markdown), or publish a root Markdown file: /llms.md, /auth.md or /agents.md.',
    'https://www.rfc-editor.org/rfc/rfc9110#name-content-negotiation',
  ),
  'markdown-negotiation-vary': template(
    'markdown-negotiation-vary',
    'Serve the homepage as Markdown to requests that ask for it and as HTML to browsers, and send Vary: Accept so caches keep the two apart.',
    'https://www.rfc-editor.org/rfc/rfc9110#field.vary',
  ),
  'markdown-url-fallback': template(
    'markdown-url-fallback',
    'Serve /index.md as the homepage in Markdown, and a .md copy of each content page (/docs/auth to /docs/auth.md), typed text/markdown.',
    'https://llmstxt.org/',
    'A bonus: no .md copies cost nothing.',
    'curl --fail --silent --show-error "$PUBLIC_URL/index.md"',
  ),
  'agent-friendly-404': template(
    'agent-friendly-404',
    'Answer an address that does not exist with a real 404 (or 410), and give agents that ask for Markdown a short Markdown body saying where to look instead.',
    'https://www.rfc-editor.org/rfc/rfc9110#name-404-not-found',
  ),
  'trust-anchors': template(
    'trust-anchors',
    'Publish /about, /contact and /privacy, each with at least 500 characters of real content.',
    'https://www.rfc-editor.org/rfc/rfc9110',
  ),
  'pricing-info': template(
    'pricing-info',
    'Publish a /pricing page, or prices as schema.org Offer data, that agents can read without signing in.',
    'https://schema.org/Offer',
  ),
  'ard-catalog': template(
    'ard-catalog',
    'Publish an Agentic Resource Discovery catalog at /.well-known/ard.json listing your MCP servers, agents, skills and APIs, each entry with a urn:air identifier, a media type and exactly one of url or data.',
    'https://agenticresourcediscovery.org/',
    'The older /.well-known/ai-catalog.json is read too.',
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/ard.json"',
  ),
  'ai-catalog-published': template(
    'ai-catalog-published',
    'Serve the same catalog at /.well-known/ai-catalog.json, the AI Catalog Standard’s own address.',
    'https://ai-catalog.io/',
    'A bonus: a catalog at ard.json alone costs nothing.',
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/ai-catalog.json"',
  ),
  'ard-entries-valid': template(
    'ard-entries-valid',
    'Complete every catalog entry: a urn:air identifier anchored to your domain, a displayName, a media type and exactly one of url or data.',
    'https://agenticresourcediscovery.org/',
  ),
  'ard-trust-manifest': template(
    'ard-trust-manifest',
    'Add a trustManifest (a verifiable identity such as did:web for your domain, attestations or a signature) to your catalog entries.',
    'https://agenticresourcediscovery.org/',
  ),
  'agent-discovery-file': template(
    'agent-discovery-file',
    'Publish an Agent Skills index at /.well-known/agent-skills/index.json listing your skills, each with a name and a description.',
    'https://agentskills.io/',
    undefined,
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/agent-skills/index.json"',
  ),
  'agent-skills-index-v2': template(
    'agent-skills-index-v2',
    'Move the Agent Skills index to the v0.2.0 schema ($schema https://schemas.agentskills.io/discovery/0.2.0/schema.json) and give every entry a type (skill-md or archive), a url and a sha256 digest of the artifact’s bytes.',
    'https://agentskills.io/',
  ),
  'registry-branding': template(
    'registry-branding',
    'Give the MCP server card at /.well-known/mcp/server-card.json a display name, an icon and a description.',
    'https://github.com/modelcontextprotocol/ext-server-card',
  ),
  'mcp-server-card': template(
    'mcp-server-card',
    'Publish a server card for each MCP server at <server URL>/server-card (or list it in your catalog) following the server-card schema: $schema, a reverse-DNS name, a description of up to 100 characters, a version, and the server’s address in remotes[].url.',
    'https://github.com/modelcontextprotocol/ext-server-card',
  ),
  'mcp-well-known-discovery': template(
    'mcp-well-known-discovery',
    'Make the MCP server findable: serve /.well-known/mcp, publish /.well-known/mcp/server-card.json, or name the server’s address in llms.txt.',
    'https://modelcontextprotocol.io/',
  ),
  webmcp: template(
    'webmcp',
    'Register in-page tools with document.modelContext.registerTool() so browser agents can act on the page.',
    'https://github.com/webmachinelearning/webmcp',
    'WebMCP is a proposal; keep the page usable without it.',
  ),
  'openapi-spec': template(
    'openapi-spec',
    'Publish your OpenAPI description at /openapi.json (or /openapi.yaml), or link it with rel="service-desc".',
    'https://spec.openapis.org/oas/latest.html',
    undefined,
    'curl --fail --silent --show-error "$PUBLIC_URL/openapi.json"',
  ),
  'api-error-model': template(
    'api-error-model',
    'Define an error schema in components.schemas (or use application/problem+json) and reference it from your 4xx and 5xx responses.',
    'https://www.rfc-editor.org/rfc/rfc9457',
  ),
  'api-schema-analysis': template(
    'api-schema-analysis',
    'Give every operation in your OpenAPI description a unique operationId and a summary or description.',
    'https://spec.openapis.org/oas/latest.html#operation-object',
  ),
  'function-calling-compat': template(
    'function-calling-compat',
    'Give every operation a unique operationId: agents turn each operation into a function named after it.',
    'https://spec.openapis.org/oas/latest.html#operation-object',
  ),
  'idempotency-key-support': template(
    'idempotency-key-support',
    'Accept an Idempotency-Key header on your POST, PUT and PATCH operations and declare it in your OpenAPI description.',
    'https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/',
  ),
  'scoped-permissions': template(
    'scoped-permissions',
    'Declare named OAuth scopes where machines read them: in your OpenAPI security schemes, or as scopes_supported in protected resource metadata.',
    'https://www.rfc-editor.org/rfc/rfc9728',
  ),
  'oauth-support': template(
    'oauth-support',
    'Publish OAuth authorization server metadata at /.well-known/oauth-authorization-server (or OpenID Connect discovery at /.well-known/openid-configuration) with issuer, authorization_endpoint and token_endpoint.',
    'https://www.rfc-editor.org/rfc/rfc8414',
  ),
  'oauth-protected-resource': template(
    'oauth-protected-resource',
    'Publish protected resource metadata at /.well-known/oauth-protected-resource with resource and your authorization servers, scopes or bearer methods.',
    'https://www.rfc-editor.org/rfc/rfc9728',
    undefined,
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/oauth-protected-resource"',
  ),
  'agent-auth-discovery-metadata': template(
    'agent-auth-discovery-metadata',
    'List your authorization server in the resource metadata’s authorization_servers, add an agent_auth block (identity_endpoint, identity_types_supported) to the server metadata, and point agent_auth.skill at your /auth.md.',
    'https://github.com/workos/auth.md',
  ),
  'web-bot-auth-directory': template(
    'web-bot-auth-directory',
    'Publish a Web Bot Auth key directory at /.well-known/http-message-signatures-directory: a JSON keys array of Ed25519 JWKs, each with kty OKP, crv Ed25519, kid, nbf and exp.',
    'https://datatracker.ietf.org/doc/draft-meunier-http-message-signatures-directory/',
    undefined,
    'curl --fail --silent --show-error "$PUBLIC_URL/.well-known/http-message-signatures-directory"',
  ),
  'public-api': template(
    'public-api',
    'Publish an OpenAPI description (at /openapi.json, or linked with rel="service-desc") whose servers and paths point at endpoints that answer, or a GraphQL endpoint. An endpoint that answers 401 to a call without credentials counts: it is there.',
    'https://spec.openapis.org/oas/latest.html',
  ),
  'json-error-responses': template(
    'json-error-responses',
    'Answer every API error, a 404 for an unknown path included, with a JSON body (application/json or application/problem+json) that carries an error code and a message, never an HTML error page.',
    'https://www.rfc-editor.org/rfc/rfc9457',
    undefined,
    'curl --silent --show-error --include "$PUBLIC_API_URL/does-not-exist"',
  ),
  'rate-limit-headers': template(
    'rate-limit-headers',
    'Send the standard RateLimit and RateLimit-Policy headers on API answers, and Retry-After on a 429. Replace the older X-RateLimit-* headers or send both.',
    'https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/',
    undefined,
    'curl --silent --show-error --include "$PUBLIC_API_URL"',
  ),
  'agent-auth-www-authenticate': template(
    'agent-auth-www-authenticate',
    'Answer an API call without credentials with 401 and WWW-Authenticate: Bearer resource_metadata="<https URL of /.well-known/oauth-protected-resource on the API host>".',
    'https://www.rfc-editor.org/rfc/rfc9728#name-www-authenticate-response',
    undefined,
    'curl --silent --show-error --include "$PUBLIC_API_URL"',
  ),
  'agent-auth-endpoints-reachable': template(
    'agent-auth-endpoints-reachable',
    'Make every endpoint the agent_auth block advertises (identity_endpoint, claim_endpoint, events_endpoint) answer: any status but 404. Remove an endpoint you no longer serve from the block.',
    'https://github.com/workos/auth.md',
    undefined,
    'curl --silent --show-error --include --request OPTIONS "$ENDPOINT_URL"',
  ),
  'auth-md-walkthrough-simulation': template(
    'auth-md-walkthrough-simulation',
    'Make the chain from /auth.md work end to end: publish protected-resource metadata that lists your authorization server, publish that server’s metadata, and give it an agent_auth block with identity_endpoint.',
    'https://github.com/workos/auth.md',
  ),
  'mcp-error-handling': template(
    'mcp-error-handling',
    'Answer a malformed or invalid MCP request (a missing argument, an unknown method) with a JSON-RPC error object carrying a numeric code and a message.',
    'https://www.jsonrpc.org/specification#error_object',
  ),
  'mcp-resource-quality': template(
    'mcp-resource-quality',
    'Make every resource resources/list returns readable with resources/read: give each a valid mimeType and content that is not empty.',
    'https://modelcontextprotocol.io/specification/2025-11-25/server/resources',
  ),
  'mcp-app-registry': template(
    'mcp-app-registry',
    'Serve your interactive views as MCP App ui:// resources and point tools at them with _meta.ui.resourceUri.',
    'https://github.com/modelcontextprotocol/ext-apps',
  ),
  'mcp-apps-ui-quality': template(
    'mcp-apps-ui-quality',
    'Serve each ui:// view as text/html;profile=mcp-app, start its HTML with <!DOCTYPE html>, add <meta name="color-scheme" content="light dark">, and keep secrets out of the markup.',
    'https://github.com/modelcontextprotocol/ext-apps',
  ),
  'mcp-view-domain': template(
    'mcp-view-domain',
    'Serve each MCP App view as public HTML: an inline view with its doctype and no sign-in form; a view loaded from a web address answering 200 text/html without sign-in.',
    'https://github.com/modelcontextprotocol/ext-apps',
  ),
  'mcp-view-csp': template(
    'mcp-view-csp',
    'Declare _meta.ui.csp on a view only for the origins it really needs (its MCP server for connections, named origins for images, scripts and styles), never a wildcard.',
    'https://github.com/modelcontextprotocol/ext-apps',
  ),
  'a2ui-support': template(
    'a2ui-support',
    'Let agents render your product inside the conversation: MCP App ui:// views, or OpenAI Apps SDK templates.',
    'https://github.com/modelcontextprotocol/ext-apps',
  ),
  'nlweb-ask': template(
    'nlweb-ask',
    'Serve NLWeb’s /ask: it takes a natural-language query and answers JSON with _meta naming response_type and version.',
    'https://github.com/microsoft/NLWeb',
    undefined,
    'curl --silent --show-error "$PUBLIC_URL/ask?query=test&streaming=false"',
  ),
  'nlweb-streaming': template(
    'nlweb-streaming',
    'Stream /ask answers as server-sent events (Content-Type: text/event-stream) with NLWeb’s start, result and complete events.',
    'https://github.com/microsoft/NLWeb',
    undefined,
    'curl --silent --show-error --header "Accept: text/event-stream" "$PUBLIC_URL/ask?query=test"',
  ),
  'onboarding-friction': template(
    'onboarding-friction',
    'Let an agent reach a first API call with no person in the loop: a free tier or trial, API keys it can create itself, a sandbox, or read endpoints that need no key at all.',
    'https://github.com/workos/auth.md',
  ),
  'acp-support': template(
    'acp-support',
    'Serve the Agentic Commerce Protocol checkout API at /checkout_sessions, and answer OPTIONS there by allowing POST or with an ACP error object (type, code, message).',
    'https://github.com/agentic-commerce-protocol/agentic-commerce-protocol',
    'One agent payment protocol is enough: skip this if you support another.',
    'curl --silent --show-error --include --request OPTIONS "$PUBLIC_API_URL/checkout_sessions"',
  ),
  'agentic-search-specific': template(
    'agentic-search-specific',
    'Give your developer resources (API reference, OpenAPI file, auth guide, developer portal, MCP server, SDK docs) predictable addresses on your own domain, put the product’s name in their titles and headings, and link them from llms.txt and the homepage.',
    'https://llmstxt.org/',
    'The result rests on one search; a page missing from it is not proof it is unindexed.',
  ),
  'brand-search-accuracy': template(
    'brand-search-accuracy',
    'Make your own domain the top answer for your name: say plainly what the product is in the homepage title and first heading, keep one canonical domain without redirect chains, and earn links to it from press and directories.',
    'https://developers.google.com/search/docs/fundamentals/seo-starter-guide',
    'A name that is also a common word ranks slowly; describe the product next to it everywhere.',
  ),
  'wikipedia-presence': template(
    'wikipedia-presence',
    'Make sure the company’s Wikidata entity sets its official website (property P856) to your domain, and that its Wikipedia article lists the domain as its official website. If there is no article, earn independent coverage first; Wikipedia requires notability and cited sources.',
    'https://www.wikidata.org/wiki/Property:P856',
    'Do not write your own Wikipedia article: conflict-of-interest edits are removed.',
  ),
  'mcp-registry-listed': template(
    'mcp-registry-listed',
    'Publish your MCP server to the official MCP Registry (registry.modelcontextprotocol.io) under your domain’s namespace (`com.example/…`, proved by DNS or HTTP), or under another domain namespace with your domain as its website or remote address; or publish its npm package with your domain or GitHub account in `homepage` and `repository`. Link the registry entry from your docs.',
    'https://modelcontextprotocol.io/registry/quickstart',
    'What counts: an active MCP Registry server under your domain’s namespace, or under another domain namespace with its website or remote address on your domain (the registry checks only namespaces, so a website or address under a GitHub namespace does not count); an npm MCP package you publish; or a link from your pages to your server’s Smithery or mcp.so page.',
  ),
  'npm-sdk-package': template(
    'npm-sdk-package',
    'Publish your JavaScript or TypeScript SDK on npm under your company’s name or scope, with `homepage` set to your domain and `repository` to your own GitHub repository.',
    'https://docs.npmjs.com/cli/configuring-npm/package-json#homepage',
    'Those two links are how an agent tells your SDK from a lookalike.',
    'npm view "$PACKAGE_NAME" homepage repository',
  ),
  'agent-rules-repo': template(
    'agent-rules-repo',
    'Add an AGENTS.md (or CLAUDE.md, .cursorrules, .windsurfrules) to your public SDK or example repositories, telling coding agents how to use your product correctly, and link those repositories from your docs and llms.txt.',
    'https://agents.md/',
    'Keep the instructions about using your product, not about your internal build.',
  ),
  'agent-plugins-repo': template(
    'agent-plugins-repo',
    'Bundle your agent skills and MCP servers as an Agent Plugin: a plugin.json in a public repository with the agent-plugins.org `$schema` and a `name`.',
    'https://agent-plugins.org/specification',
    'An emerging format: it never costs points.',
  ),
  'chatgpt-app-listed': template(
    'chatgpt-app-listed',
    'Build an app for ChatGPT with the Apps SDK and submit it to the ChatGPT app directory.',
    'https://developers.openai.com/apps-sdk',
    'The directory is curated: absence never costs points.',
  ),
  'skills-sh-listed': template(
    'skills-sh-listed',
    'Publish agent skills (a SKILL.md per skill) in a public repository under your company’s GitHub account, so skills.sh lists them as yours.',
    'https://skills.sh/docs',
    'Skills others publish about your product do not count.',
    'npx skills find "$COMPANY_NAME"',
  ),
  'skills-sh-quality': template(
    'skills-sh-quality',
    'Publish five or more skills under your company’s GitHub account, each with a descriptive name and a clear SKILL.md, covering the different jobs agents do with your product.',
    'https://skills.sh/docs',
    'Skills others publish about your product do not count.',
    'npx skills find "$COMPANY_NAME"',
  ),
  'cli-tool': template(
    'cli-tool',
    'Publish an official command-line tool for your product as an npm package (with a `bin` entry) under your company’s name or scope, and link it from your docs and llms.txt.',
    'https://docs.npmjs.com/cli/configuring-npm/package-json#bin',
    'Coding agents work in the terminal: a CLI lets them use your product without writing API calls.',
  ),
};

export function templateFamily(checkId: string) {
  const family = checkId.replace(/^(?:foundation|protocol|capability)\./, '');
  if (family === 'readability') return 'markdown';
  if (family === 'structure') return 'document-structure';
  if (family === 'navigation') return 'links';
  return family;
}
export function templatesFor(checkId: string): readonly RemediationTemplate[] {
  const scored = checkTemplates[checkId as CatalogId];
  if (scored) return [scored];
  const family = templateFamily(checkId);
  const names =
    family === 'api-description'
      ? ['openapi', 'graphql', 'api-catalog']
      : family === 'authentication'
        ? ['oauth-server', 'oauth-resource', 'auth-md']
        : family === 'agent-interfaces'
          ? ['mcp-card', 'mcp-runtime', 'a2a', 'agent-skills', 'webmcp', 'ard']
          : [family];
  return names
    .map((n) => remediationTemplates[n])
    .filter((t): t is RemediationTemplate => !!t);
}
