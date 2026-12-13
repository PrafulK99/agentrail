import type {
  ReadinessDetails,
  ReadinessResult,
} from '@agentrail/readiness-contracts';
import { COLLECTION_REASON } from '../checks/foundations/http.js';

type ReadinessMethod = ReadinessResult['method'];

/** A stored result cannot be worded: a reason or a detail it needs is missing. */
export class DetailSentenceError extends Error {
  override readonly name = 'DetailSentenceError';
}

function text(d: ReadinessDetails, key: string): string {
  const value = d[key];
  if (value === undefined)
    throw new DetailSentenceError(
      `the sentence needs ${key}, which the result lacks`,
    );
  return String(value);
}

/**
 * What a cause recorded as a code means, in a site owner's words. The
 * engine's own codes and the collector's codes (`collection.deadline_exhausted`)
 * each have their own words; a collector code this list does not name reads
 * as its family's words, because the collector names new ones as it meets
 * them.
 */
const CAUSE_WORDS: Readonly<Record<string, string>> = {
  'collection.not_observed': 'the scan did not reach it',
  'collection.access_blocked': 'the site refused access',
  'collection.server_error': 'the site had a server error',
  'collection.deadline_exhausted': 'the scan ran out of time',
  'collection.cancelled': 'the scan was stopped before it got there',
  'collection.network_error': 'the connection to the site failed',
  'collection.robots_unreachable': "the site's robots.txt could not be read",
  'collection.robots_match_exhausted':
    "the site's robots.txt is too complex to read",
  'collection.reference_expansion_exhausted':
    'it links to more files than the scan follows',
  'collection.no_resolver': "the scan could not look up the site's address",
  [COLLECTION_REASON.NOT_A_PAGE]: 'it is a download, not a page',
  [COLLECTION_REASON.DIGEST_ONLY]: 'the scan read it only to check its digest',
  'destination.robots_disallowed': "the site's robots.txt does not allow it",
  'destination.out_of_scope':
    'it is on another site, which this scan does not read',
  'destination.blocked': 'its address is not on the public internet',
  'destination.invalid_url': 'its address is not a valid web address',
  'http.timeout': 'the site took too long to answer',
  'http.connection_reset': 'the site closed the connection',
  'http.connection_refused': 'the site refused the connection',
  'http.connection_unreachable': 'the site could not be reached',
  'http.name_not_found': "the site's address could not be found",
  'http.tls_error': "the site's secure connection failed",
  'http.redirect_loop': 'the site redirects in a loop',
  'http.invalid_redirect': 'the site redirects to an address that is not valid',
  'http.metadata_post_redirect':
    'the site redirected a request that must not be redirected',
  'robots.http_failure': "the site's robots.txt answered with an error",
  'robots.parser_limit': "the site's robots.txt is too large to read",
  'mcp.public_auth_challenge': 'the MCP server asks for sign-in',
  'mcp.http_unverified': 'the MCP server answered with an unexpected status',
  'mcp.interrupted_stream': 'the MCP server stopped answering partway',
  'browser.method_blocked':
    'the page sends requests that a browser scan does not make',
  // An observation's state, recorded as the cause where no code says more.
  blocked: 'the site refused access',
  truncated: 'it was cut short before the end',
  error: 'the site gave no full answer',
  unsupported: 'it is in a form the scan cannot read',
};

/** The words for a collector code `CAUSE_WORDS` does not name, by family. */
const CAUSE_FAMILY_WORDS: Readonly<Record<string, string>> = {
  collection: 'the scan could not read it',
  destination: 'the scan does not read that address',
  http: 'the site could not be reached',
  dns: "the site's DNS records could not be read",
  mcp: "the MCP server's answer could not be read",
  metadata: 'a file it links to could not be read',
  browser: 'the page could not be loaded in a browser',
  robots: "the site's robots.txt could not be read",
};

/** The words for the HTTP status agents were turned away with. */
function refusalWords(status: number): string | null {
  if (status === 401) return 'the site asks for sign-in';
  if (status === 403) return 'the site refused access';
  if (status === 429)
    return 'the site turned the scan away for asking too often';
  if (status === 503) return 'the site said it is temporarily unavailable';
  if (status >= 500) return 'the site had a server error';
  return null;
}

const CODE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/;

/**
 * A recorded cause as words a site owner reads: a code becomes its words, and
 * a cause already written as words is left as it is. A code with no words is
 * our bug: a sentence never shows one.
 */
export function causeWords(cause: string): string {
  const words = CAUSE_WORDS[cause];
  if (words !== undefined) return words;
  if (!CODE.test(cause)) return cause;
  const status = /^access\.http_(\d{3})$/.exec(cause)?.[1];
  const family =
    status === undefined
      ? CAUSE_FAMILY_WORDS[cause.slice(0, cause.indexOf('.'))]
      : refusalWords(Number(status));
  if (family === undefined || family === null)
    throw new DetailSentenceError(`no words for the cause ${cause}`);
  return family;
}

const causeOf = (d: ReadinessDetails) => causeWords(text(d, 'cause'));

/**
 * The sentence a check's result shows, built on read from the reason it
 * recorded and its details; sentences are never stored, so rewording one
 * changes every scan's page. Every reason a check or the engine records has
 * a sentence here: `ReasonCode` is what they may record.
 */
export const DETAIL_SENTENCES = {
  'collection.not_observed': () =>
    'The scan did not reach what this check reads.',
  'collection.unreadable': (d: ReadinessDetails) =>
    `What this check reads could not be read: ${causeOf(d)}.`,
  'applicability.fact_undecided': (d: ReadinessDetails) =>
    `Whether the site has ${text(d, 'fact').replaceAll('-', ' ')} could not be decided: ${causeOf(d)}.`,
  'applicability.runs_on_website': () => 'Runs on website scans only.',
  'applicability.no_api': () => 'No API to check.',
  'applicability.no_rest_api': () => 'No REST API to check.',
  'applicability.no_graphql_api': () => 'No GraphQL API to check.',
  'applicability.no_openapi': () => 'No OpenAPI description to check.',
  'applicability.no_developer_audience': () =>
    'The product is not meant for developers.',
  'applicability.no_paid_product': () => 'The site sells nothing.',
  'applicability.no_mcp_server': () => 'No MCP server was found.',
  'applicability.no_mcp_app': () => 'No MCP App was found.',
  'applicability.no_api_or_mcp_server': () => 'No API and no MCP server.',
  'access.cant_get_in': (d: ReadinessDetails) =>
    `Agents can't get in: ${causeOf(d)}.`,
  'page.not_html': (d: ReadinessDetails) =>
    `The entry page is not an HTML page (${text(d, 'type')}).`,
  'pages.none_read': () => 'No page was read, so there is nothing to look at.',
  'page.unparsed': (d: ReadinessDetails) =>
    `${text(d, 'url')} is too large or too deeply nested to read to the end.`,
  'content.little_text': (d: ReadinessDetails) =>
    `Only ${text(d, 'characters')} characters of text without JavaScript; agents that do not run it see almost nothing.`,
  'content.no_h1': (d: ReadinessDetails) =>
    `${text(d, 'characters')} characters of text without JavaScript, but no H1 heading.`,
  'content.structure_gaps': (d: ReadinessDetails) =>
    `${text(d, 'characters')} characters with an H1, but the first heading is H${text(d, 'firstHeading')}, headings skip up to ${text(d, 'skip')} levels, or text is ${text(d, 'ratioPercent')}% of the page (target 5%).`,
  'content.readable': (d: ReadinessDetails) =>
    `${text(d, 'characters')} characters with well-ordered headings, ${text(d, 'ratioPercent')}% of the page.`,
  'metadata.complete': () =>
    'The canonical URL, language, Open Graph image and type are all set.',
  'metadata.partial': (d: ReadinessDetails) =>
    `${text(d, 'present')} of 4 signals set; missing ${text(d, 'missing')}.`,
  'metadata.none': () =>
    'None of the canonical URL, language, Open Graph image and type is set.',
  'redirect.clean': (d: ReadinessDetails) =>
    `No client-side redirect stubs (meta refresh or script) across ${text(d, 'pages')} pages.`,
  'redirect.entry_stub': (d: ReadinessDetails) =>
    `The entry page sends agents on with a ${text(d, 'problem').replaceAll('_', ' ')} instead of serving its content.`,
  'redirect.pages': (d: ReadinessDetails) =>
    `${text(d, 'count')} of ${text(d, 'pages')} pages send agents on client-side, such as ${text(d, 'url')} (${text(d, 'problem').replaceAll('_', ' ')}).`,
  'token_budget.fits': (d: ReadinessDetails) =>
    `All ${text(d, 'pages')} pages fit an agent's context (largest about ${text(d, 'largestTokens')} tokens).`,
  'token_budget.over': (d: ReadinessDetails) =>
    `${text(d, 'over')} of ${text(d, 'pages')} pages exceed about 25,000 tokens, such as ${text(d, 'url')} (about ${text(d, 'tokens')} tokens).`,
  'ax.no_server_html': () => 'No HTML entry page to read.',
  'ax.no_controls': () => 'The entry page has no controls to name.',
  'ax.structured': (d: ReadinessDetails) =>
    `A main region, ${text(d, 'h1')} H1 and headings that skip at most ${text(d, 'skip')} levels.`,
  'ax.structure_incomplete': (d: ReadinessDetails) =>
    `Main region: ${text(d, 'main')}, ${text(d, 'landmarks')} of 4 landmarks, ${text(d, 'h1')} H1, headings skip up to ${text(d, 'skip')} levels.`,
  'ax.names_present': (d: ReadinessDetails) =>
    `${text(d, 'named')} of ${text(d, 'controls')} controls have a name (${text(d, 'percent')}%).`,
  'ax.names_missing': (d: ReadinessDetails) =>
    `Only ${text(d, 'named')} of ${text(d, 'controls')} controls have a name (${text(d, 'percent')}%).`,
  'link_headers.none': () => 'The entry page sends no Link header.',
  'link_headers.no_agent_relation': () =>
    'The Link header points agents at nothing useful (no sitemap, description or catalog).',
  'link_headers.present': (d: ReadinessDetails) =>
    `The Link header points agents at: ${text(d, 'relations')}.`,
  'markdown_alternate.none': (d: ReadinessDetails) =>
    `None of the ${text(d, 'pages')} pages read links to a Markdown copy.`,
  'markdown_alternate.serves_markdown': (d: ReadinessDetails) =>
    `The Markdown copy at ${text(d, 'url')} serves Markdown.`,
  'markdown_alternate.broken': (d: ReadinessDetails) =>
    `The Markdown copy at ${text(d, 'url')} answered HTTP ${text(d, 'status')}.`,
  'markdown_alternate.serves_html': (d: ReadinessDetails) =>
    `The advertised Markdown copy at ${text(d, 'url')} serves HTML.`,
  'json_ld.none': () => 'The entry page has no JSON-LD.',
  'json_ld.no_identity': (d: ReadinessDetails) =>
    `${text(d, 'blocks')} JSON-LD block(s), but none says what the site is (SoftwareApplication, Product, Organization, Person or Article).`,
  'json_ld.partial_identity': (d: ReadinessDetails) =>
    `JSON-LD ${text(d, 'type')} found; missing ${text(d, 'missing')}.`,
  'json_ld.rich_identity': (d: ReadinessDetails) =>
    `JSON-LD ${text(d, 'type')} with name, description, url and more.`,
  'entity_linking.none': () =>
    'The JSON-LD links to no profile elsewhere (sameAs).',
  'entity_linking.one_site': (d: ReadinessDetails) =>
    `The JSON-LD links to one profile elsewhere (${text(d, 'sites')}).`,
  'entity_linking.strong': (d: ReadinessDetails) =>
    `The JSON-LD links to profiles on ${text(d, 'sites')}.`,
  'org_schema.none': () => 'No Organization in the JSON-LD.',
  'org_schema.partial': (d: ReadinessDetails) =>
    `Organization found; missing ${text(d, 'missing')}.`,
  'org_schema.complete': () => 'Organization with contactPoint and address.',
  'robots.no_rules': () =>
    'No robots.txt rules, so every agent may read the site.',
  'robots.allowed': (d: ReadinessDetails) =>
    `robots.txt lets all ${text(d, 'checked')} agents read the entry page.`,
  'robots.some_restricted': (d: ReadinessDetails) =>
    `robots.txt keeps ${text(d, 'restricted')} off the entry page.`,
  'robots.all_restricted': (d: ReadinessDetails) =>
    `robots.txt keeps every agent checked off the entry page (${text(d, 'restricted')}).`,
  'sitemap.found': (d: ReadinessDetails) =>
    `Sitemap at ${text(d, 'url')} (${text(d, 'entries')} entries).`,
  'sitemap.none': () => 'No sitemap found.',
  'llms.none': () => 'No llms.txt at the site root.',
  'llms.not_a_file': () => 'llms.txt answers with a web page, not the file.',
  'llms.unformatted': () =>
    'llms.txt lacks a top heading, Markdown links to follow, 5 non-empty lines or 100 characters.',
  'llms.too_long': (d: ReadinessDetails) =>
    `llms.txt is well formatted but ${text(d, 'characters')} characters long, more than an index of 30,000.`,
  'llms.formatted': (d: ReadinessDetails) =>
    `llms.txt is well formatted: ${text(d, 'lines')} lines, ${text(d, 'links')} links, ${text(d, 'characters')} characters.`,
  'a2a.none': () => 'No A2A agent card at /.well-known/agent-card.json.',
  'a2a.invalid': (d: ReadinessDetails) =>
    `The A2A agent card is not valid (${text(d, 'reason')}).`,
  'a2a.valid': (d: ReadinessDetails) =>
    `A2A agent card for "${text(d, 'name')}".`,
  'api_catalog.none': () => 'No API catalog at /.well-known/api-catalog.',
  'api_catalog.invalid': (d: ReadinessDetails) =>
    `The API catalog is not a valid linkset (${text(d, 'reason')}).`,
  'api_catalog.no_items': () =>
    'The API catalog lists no APIs (no item links).',
  'api_catalog.lists_apis': (d: ReadinessDetails) =>
    `The API catalog lists ${text(d, 'apis')} API(s).`,
  'auth_md.none': () => 'No auth.md at the site root.',
  'auth_md.html': () => '/auth.md answers with a web page, not auth.md.',
  'auth_md.not_markdown': (d: ReadinessDetails) =>
    `auth.md is served as ${text(d, 'type')}, not text/markdown.`,
  'auth_md.placeholder': (d: ReadinessDetails) =>
    `auth.md is a placeholder (${text(d, 'characters')} characters, or no top heading).`,
  'auth_md.published': (d: ReadinessDetails) =>
    `auth.md served as Markdown (${text(d, 'characters')} characters).`,
  'auth_md.generic': () =>
    'auth.md reads as a general sign-in page: none of the walkthrough terms or sections.',
  'auth_md.partial': (d: ReadinessDetails) =>
    `auth.md has ${text(d, 'sections')} of 8 walkthrough sections (${text(d, 'found')}).`,
  'auth_md.structured': (d: ReadinessDetails) =>
    `auth.md has ${text(d, 'sections')} of 8 walkthrough sections and the specification's terms.`,
  'llms.found': (d: ReadinessDetails) =>
    `llms.txt at ${text(d, 'url')} (${text(d, 'characters')} characters).`,
  'llms.placeholder': (d: ReadinessDetails) =>
    `llms.txt has only ${text(d, 'characters')} characters, too little to guide an agent (100 or more).`,
  'llms.none_anywhere': () =>
    'No llms.txt at /llms.txt or /.well-known/llms.txt.',
  'llms_links.no_llms': () => 'No llms.txt, so no links to follow.',
  'llms_links.resolve': (d: ReadinessDetails) =>
    `All ${text(d, 'links')} links from llms.txt that the scan followed lead to real content.`,
  'llms_links.broken': (d: ReadinessDetails) =>
    `${text(d, 'broken')} of ${text(d, 'links')} links from llms.txt lead nowhere real, such as ${text(d, 'url')}.`,
  'modular_llms.none': () =>
    'No llms.txt for a section of the site (such as /docs/llms.txt).',
  'modular_llms.one_section': (d: ReadinessDetails) =>
    `One section has its own llms.txt (${text(d, 'sections')}); a second earns the bonus.`,
  'modular_llms.sections': (d: ReadinessDetails) =>
    `Sections with their own llms.txt: ${text(d, 'sections')}.`,
  'schemamap.none': () => 'robots.txt has no schemamap line.',
  'schemamap.valid': (d: ReadinessDetails) =>
    `Schema Map at ${text(d, 'url')}.`,
  'schemamap.invalid': (d: ReadinessDetails) =>
    `The schemamap line points at ${text(d, 'url')}, which is not a Schema Map.`,
  'pricing_md.none': () => 'No /pricing.md.',
  'pricing_md.not_markdown': (d: ReadinessDetails) =>
    `/pricing.md answers with a web page (${text(d, 'type')}), not Markdown.`,
  'pricing_md.found': (d: ReadinessDetails) =>
    `/pricing.md in Markdown (${text(d, 'lines')} lines).`,
  'frontmatter.no_markdown': () => 'The site serves no Markdown to look at.',
  'frontmatter.complete': (d: ReadinessDetails) =>
    `${text(d, 'url')} opens with frontmatter: a title and a description, canonical URL or date.`,
  'frontmatter.incomplete': (d: ReadinessDetails) =>
    `The frontmatter of ${text(d, 'url')} lacks a title, or a description, canonical URL or date.`,
  'frontmatter.none': (d: ReadinessDetails) =>
    `None of the ${text(d, 'documents')} Markdown documents served opens with frontmatter.`,
  'fences.no_markdown': () => 'The site serves no Markdown to look at.',
  'fences.balanced': (d: ReadinessDetails) =>
    `Code fences are closed in all ${text(d, 'documents')} Markdown documents.`,
  'fences.unclosed': (d: ReadinessDetails) =>
    `${text(d, 'url')} leaves a code fence open, so the rest of it reads as code.`,
  'agents.welcome': (d: ReadinessDetails) =>
    `All ${text(d, 'agents')} AI agents got the homepage.`,
  'agents.refused': (d: ReadinessDetails) =>
    `The homepage turned away ${text(d, 'refused')}.`,
  'agent_markdown.served': () =>
    'An AI agent asking for HTML is served Markdown.',
  'agent_markdown.html': () =>
    'AI agents asking for the homepage get HTML, not Markdown.',
  'negotiation.served': () =>
    'The homepage answers a request for Markdown with Markdown.',
  'negotiation.root_file': (d: ReadinessDetails) =>
    `Markdown served at ${text(d, 'url')}.`,
  'negotiation.none': (d: ReadinessDetails) =>
    `Asked for Markdown, the homepage answers ${text(d, 'type')}, and no root Markdown file answers.`,
  'vary.no_negotiation': (d: ReadinessDetails) =>
    `Asked for Markdown, the homepage answers ${text(d, 'type')}.`,
  'vary.accept': () =>
    'The homepage serves Markdown on request, HTML to browsers, and says Vary: Accept.',
  'vary.missing': (d: ReadinessDetails) =>
    `The homepage serves Markdown on request, but its Vary header (${text(d, 'vary')}) does not name Accept.`,
  'md_fallback.no_index': () => '/index.md does not answer with Markdown.',
  'md_fallback.homepage_only': (d: ReadinessDetails) =>
    `/index.md serves Markdown, but ${text(d, 'missing')} of ${text(d, 'twins')} page .md copies do not.`,
  'md_fallback.everywhere': (d: ReadinessDetails) =>
    `/index.md and all ${text(d, 'twins')} page .md copies serve Markdown.`,
  'not_found.soft': (d: ReadinessDetails) =>
    `An address that does not exist answers HTTP ${text(d, 'status')}, not 404.`,
  'not_found.status_only': (d: ReadinessDetails) =>
    `An address that does not exist answers HTTP ${text(d, 'status')}, with no Markdown explanation.`,
  'not_found.markdown': (d: ReadinessDetails) =>
    `An address that does not exist answers HTTP ${text(d, 'status')} with a Markdown explanation.`,
  'trust.all': () => 'About, contact and privacy pages with real content.',
  'trust.some': (d: ReadinessDetails) =>
    `Real pages: ${text(d, 'found')}; missing or thin: ${text(d, 'missing')}.`,
  'trust.none': () => 'No about, contact or privacy page with real content.',
  'pricing.page': (d: ReadinessDetails) => `Pricing page at ${text(d, 'url')}.`,
  'pricing.offer_data': (d: ReadinessDetails) =>
    `Prices published as structured data on ${text(d, 'url')}.`,
  'pricing.link_only': (d: ReadinessDetails) =>
    `A pricing link (${text(d, 'url')}) but no pricing page at /pricing.`,
  'pricing.none': () => 'No pricing page or price data found.',
  'ard.none': () =>
    'No /.well-known/ard.json, no same-site rel="ard" link, and no legacy /.well-known/ai-catalog.json.',
  'ard.invalid': (d: ReadinessDetails) =>
    `The catalog at ${text(d, 'url')} is present but invalid: ${text(d, 'problem')}.`,
  'ard.valid': (d: ReadinessDetails) =>
    `Catalog at ${text(d, 'url')} with ${text(d, 'entries')} entries.`,
  'ai_catalog.none': () => 'No catalog at /.well-known/ai-catalog.json.',
  'ai_catalog.valid': (d: ReadinessDetails) =>
    `Catalog at /.well-known/ai-catalog.json with ${text(d, 'entries')} entries.`,
  'ard.no_catalog': () => 'No catalog, so nothing to look at.',
  'ard_entries.valid': (d: ReadinessDetails) =>
    `All ${text(d, 'entries')} catalog entries are complete and anchored to the site.`,
  'ard_entries.some_invalid': (d: ReadinessDetails) =>
    `${text(d, 'valid')} of ${text(d, 'entries')} catalog entries are complete and anchored to the site: ${text(d, 'problems')}.`,
  'ard_trust.present': (d: ReadinessDetails) =>
    `${text(d, 'trusted')} of ${text(d, 'entries')} catalog entries carry a trust manifest.`,
  'ard_trust.none': () => 'No catalog entry carries a trust manifest.',
  'skills_index.none': () =>
    'No Agent Skills index at /.well-known/agent-skills/index.json.',
  'skills_index.invalid': () =>
    'The Agent Skills index is not a list of skills.',
  'skills_index.undescribed': (d: ReadinessDetails) =>
    `The Agent Skills index lists ${text(d, 'skills')} skills, not all with a name and description.`,
  'skills_index.found': (d: ReadinessDetails) =>
    `Agent Skills index with ${text(d, 'skills')} described skills.`,
  'skills_v2.schema': (d: ReadinessDetails) =>
    `The Agent Skills index declares ${text(d, 'schema')}, not the v0.2.0 schema.`,
  'skills_v2.untyped': (d: ReadinessDetails) =>
    `${text(d, 'typed')} of ${text(d, 'skills')} entries have a type, URL and digest.`,
  'skills_v2.verified': (d: ReadinessDetails) =>
    `Index v0.2.0; the digest of "${text(d, 'name')}" (${text(d, 'type')}) matches what it serves; ${text(d, 'others')} other skill(s) not fetched.`,
  'skills_v2.digest_mismatch': (d: ReadinessDetails) =>
    `The digest of "${text(d, 'name')}" does not match what it serves.`,
  'branding.complete': () =>
    'The MCP server card has a name, an icon and a description.',
  'branding.no_icon': () =>
    'The MCP server card has a name and a description but no icon.',
  'branding.none': () => 'No MCP server card with a name and description.',
  'card.none': () => 'No MCP server card found.',
  'card.incomplete': (d: ReadinessDetails) =>
    `The MCP server card at ${text(d, 'url')} neither follows the server-card schema nor lists its tools.`,
  'card.missing_fields': (d: ReadinessDetails) =>
    `MCP server card at ${text(d, 'url')}, missing ${text(d, 'missing')}.`,
  'card.complete': (d: ReadinessDetails) =>
    `MCP server card at ${text(d, 'url')} with every field it needs.`,
  'mcp_discovery.well_known': (d: ReadinessDetails) =>
    `The MCP server can be found at ${text(d, 'url')}.`,
  'mcp_discovery.llms': (d: ReadinessDetails) =>
    `llms.txt names the MCP server (${text(d, 'url')}).`,
  'mcp_discovery.none': () =>
    'No MCP server discovered: no server card listed in the catalog or beside a server, none at /.well-known/mcp/server-card.json, no /.well-known/mcp.json, none named in llms.txt, and no /.well-known/mcp redirect to a server.',
  'webmcp.tools': (d: ReadinessDetails) =>
    `The page registers ${text(d, 'tools')} WebMCP tools (${text(d, 'declarations')} declared in forms).`,
  'webmcp.mentioned': (d: ReadinessDetails) =>
    `WebMCP is mentioned at ${text(d, 'url')}, but the homepage exposes no tools; a mention is not an implementation, so it earns no points.`,
  'webmcp.none': () => 'No WebMCP tools on the homepage.',
  'openapi.none': () => 'No OpenAPI description found.',
  'openapi.found': (d: ReadinessDetails) =>
    `OpenAPI ${text(d, 'version')} description at ${text(d, 'url')}.`,
  'error_model.typed': () =>
    'The API description defines an error schema and its error responses use it.',
  'error_model.partial': () =>
    'The API description has an error schema its error responses do not use, or types its errors with schemas that are not errors.',
  'error_model.none': () =>
    'No error schema and no typed error responses in the API description.',
  'schema.self_describing': (d: ReadinessDetails) =>
    `All ${text(d, 'operations')} operations have an operationId and a description.`,
  'schema.gaps': (d: ReadinessDetails) =>
    `Of ${text(d, 'operations')} operations, ${text(d, 'named')} have an operationId and ${text(d, 'documented')} a description.`,
  'function_calling.compatible': (d: ReadinessDetails) =>
    `All ${text(d, 'operations')} operations have an operationId to call them by, and ${text(d, 'typed')} declare typed inputs.`,
  'function_calling.partial': (d: ReadinessDetails) =>
    `${text(d, 'named')} of ${text(d, 'operations')} operations have an operationId to call them by, and ${text(d, 'typed')} declare typed inputs.`,
  'idempotency.header': (d: ReadinessDetails) =>
    `${text(d, 'path')} accepts an Idempotency-Key header.`,
  'idempotency.none': () =>
    'No write operation accepts an Idempotency-Key header.',
  'scopes.declared': () =>
    'Named OAuth scopes are declared where agents can read them.',
  'scopes.unnamed': () =>
    'The API description declares security schemes but no named scopes.',
  'scopes.none': () => 'No machine-readable scopes.',
  'oauth.metadata': (d: ReadinessDetails) =>
    `OAuth server metadata at ${text(d, 'url')}.`,
  'oauth.none': () => 'No OAuth or OpenID Connect server metadata found.',
  'prm.found': (d: ReadinessDetails) =>
    `Protected resource metadata at ${text(d, 'url')}.`,
  'prm.incomplete': () =>
    'Protected resource metadata names the resource but nothing about how to sign in.',
  'prm.none': () => 'No protected resource metadata (RFC 9728).',
  'agent_auth.missing_metadata': () =>
    'Protected resource and authorization server metadata are not both published.',
  'agent_auth.no_block': () =>
    'Both metadata documents are published, but no authorization server linked from the resource has an agent_auth block.',
  'agent_auth.partial': (d: ReadinessDetails) =>
    `agent_auth is published, but it is incomplete or its skill (${text(d, 'skill')}) is not the site's /auth.md.`,
  'agent_auth.round_trip': () =>
    'agent_auth is published, linked from the resource, and points back to /auth.md.',
  'bot_directory.none': () =>
    'No Web Bot Auth directory at /.well-known/http-message-signatures-directory.',
  'bot_directory.invalid': () =>
    'The Web Bot Auth directory is not a list of Ed25519 keys with kid, nbf and exp.',
  'bot_directory.valid': (d: ReadinessDetails) =>
    `Web Bot Auth directory with ${text(d, 'keys')} Ed25519 keys.`,
  'mcp.connected': (d: ReadinessDetails) =>
    `MCP server at ${text(d, 'url')} answers its handshake over Streamable HTTP.`,
  'mcp.sign_in_found': (d: ReadinessDetails) =>
    `MCP server at ${text(d, 'url')}; it asks for sign-in, so its tools cannot be looked at.`,
  'mcp.not_connected': () =>
    'An MCP server is named, but the scan could not complete its handshake.',
  'mcp.none': () => 'No MCP server found.',
  'mcp.sign_in_required': () =>
    'The MCP server asks for sign-in, so this cannot be looked at.',
  'mcp.streamable_http': () =>
    'The MCP server speaks Streamable HTTP, the current transport.',
  'mcp.identity': () =>
    'The MCP server gives its name and version in its handshake.',
  'mcp.identity_incomplete': (d: ReadinessDetails) =>
    `The MCP server's handshake lacks ${text(d, 'missing')}.`,
  'mcp.no_tools': () => 'The MCP server lists no tools.',
  'mcp.names_clear': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} tool names follow one convention and say what they do.`,
  'mcp.names_unclear': (d: ReadinessDetails) =>
    `${text(d, 'named')} of ${text(d, 'tools')} tool names say what the tool does; ${text(d, 'name')} does not.`,
  'mcp.names_mixed': (d: ReadinessDetails) =>
    `The ${text(d, 'tools')} tool names mix snake_case and camelCase.`,
  'mcp.annotated': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} tools say whether they only read or can destroy.`,
  'mcp.some_annotated': (d: ReadinessDetails) =>
    `${text(d, 'annotated')} of ${text(d, 'tools')} tools say whether they only read or can destroy.`,
  'mcp.no_resources_capability': () =>
    'The MCP server does not offer resources.',
  'mcp.resources_empty': (d: ReadinessDetails) =>
    `${text(d, 'url')} offers resources but lists none.`,
  'mcp.resources_listed': () => 'The MCP server lists its resources.',
  'sandbox.found': (d: ReadinessDetails) =>
    `Sandbox environment found at ${text(d, 'url')}.`,
  'sandbox.none': () =>
    'No sandbox at /sandbox, /docs/sandbox or /docs/testing.',
  'mcp_auth.oauth_discovery': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} asks for sign-in and publishes the OAuth metadata that leads an agent to it.`,
  'mcp_auth.no_oauth_discovery': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} asks for sign-in but publishes no OAuth metadata to find it by.`,
  'mcp_auth.public': () =>
    'The MCP server asks for no sign-in, so it needs no sign-in metadata.',
  'mcp_oauth.metadata': (d: ReadinessDetails) =>
    `OAuth server metadata for the MCP server: issuer ${text(d, 'issuer')}, with sign-in and token endpoints.`,
  'mcp_oauth.incomplete': () =>
    "The MCP server's OAuth server metadata lacks its issuer, sign-in or token endpoint.",
  'mcp_oauth.none': () =>
    'The MCP server asks for sign-in, but no OAuth server metadata for it was found.',
  'mcp_pkce.s256': () =>
    "The MCP server's OAuth metadata supports PKCE with S256.",
  'mcp_pkce.missing': () =>
    "The MCP server's OAuth metadata does not list S256 in code_challenge_methods_supported.",
  'graphql.introspection_auth_gated': () =>
    'GraphQL introspection is auth-gated: agents cannot read the schema.',
  'graphql.typed_errors': (d: ReadinessDetails) =>
    `Error types are returned in payloads (${text(d, 'types')}).`,
  'graphql.no_typed_errors': () => 'No error type is returned in a payload.',
  'graphql.deprecations': () => 'The schema marks fields @deprecated.',
  'graphql.no_deprecations': () =>
    'Nothing in the schema is marked @deprecated.',
  'graphql.relay': (d: ReadinessDetails) =>
    `Relay pagination: PageInfo and ${text(d, 'connections')} Connection types.`,
  'graphql.no_relay': () => 'No Relay Connection and PageInfo types.',
  'idempotency.graphql': (d: ReadinessDetails) =>
    `The GraphQL mutation takes an idempotency key at ${text(d, 'path')}.`,
  'async.followable': (d: ReadinessDetails) =>
    `${text(d, 'path')} answers 202 and says where to follow the work.`,
  'async.untracked': (d: ReadinessDetails) =>
    `${text(d, 'path')} answers 202 but not where to follow the work (no Location header or job id).`,
  'async.none': () => 'No operation answers 202 Accepted.',
  'versioning.no_description': () =>
    'The API description could not be read for a versioning policy.',
  'versioning.policy': () =>
    'The API is versioned in its URL or headers and marks what is deprecated.',
  'versioning.no_deprecation': () =>
    'The API is versioned, but nothing is marked deprecated or given a Sunset date.',
  'versioning.no_versioning': () =>
    'Deprecations are marked, but the API is not versioned in its URL or headers.',
  'versioning.none': () =>
    'No versioning in the URL or headers and no deprecation markers.',
  'check_answer.not_asked': () =>
    'This scan was scored without asking the question this check is judged by.',
  'check_answer.unanswered': (d: ReadinessDetails) =>
    `The question this check is judged by went unanswered: ${causeOf(d)}.`,
  'public_docs.linked': () =>
    "The homepage links straight to the company's own API or developer documentation.",
  'public_docs.none': () =>
    "The homepage does not link to the company's own API or developer documentation.",
  'developer_portal.linked': () =>
    'The homepage links to a developer portal: docs, quickstarts and a self-serve way to get API keys.',
  'developer_portal.none': () =>
    'The homepage links to no developer portal where a developer can sign up and get keys without contacting anyone.',
  'method.unpublished': () => 'This check has no documented scoring rule.',
  'graphql.described': (d: ReadinessDetails) =>
    `${text(d, 'percent')}% of the schema's types and fields are described (at least 80% earns the bonus).`,
  'graphql.underdescribed': (d: ReadinessDetails) =>
    `${text(d, 'percent')}% of the schema's types and fields are described, below the 80% the bonus asks for.`,
  'payments.supported': (d: ReadinessDetails) =>
    `Supported, answered at ${text(d, 'url')}.`,
  'payments.other_protocol': (d: ReadinessDetails) =>
    `Agents can already pay by ${text(d, 'protocol')}, which earns the most; only the best way to pay counts.`,
  'payments.none': () => 'Not supported.',
  // No longer produced (2026-10-12): kept for results stored before.
  'payments.needs_write': (d: ReadinessDetails) =>
    `${text(d, 'url')} allows POST but did not answer OPTIONS as ACP does; telling more needs a POST, which the scan never sends.`,
  'scopes.zero_auth': (d: ReadinessDetails) =>
    `All ${text(d, 'calls')} GET operations the API describes without a parameter answered without credentials: nothing to scope.`,
  'public_api.graphql': (d: ReadinessDetails) =>
    `The GraphQL endpoint at ${text(d, 'url')} answers.`,
  'public_api.reachable': (d: ReadinessDetails) =>
    `The API description's endpoint ${text(d, 'url')} answered (HTTP ${text(d, 'status')}).`,
  'public_api.documented': () =>
    'No API description was found, but the homepage links the company’s own API or developer documentation.',
  'public_api.none': () =>
    'No API description, GraphQL endpoint or API documentation linked from the homepage was found.',
  'public_api.unconfirmed': () =>
    'An API description was found, but none of its endpoints answered.',
  'json_errors.found': (d: ReadinessDetails) =>
    `${text(d, 'url')} answered HTTP ${text(d, 'status')} with JSON.`,
  'json_errors.none': () =>
    'No API address the scan called answered with JSON.',
  'rate_limit.ietf': (d: ReadinessDetails) =>
    `${text(d, 'url')} answers with the standard RateLimit headers.`,
  'rate_limit.legacy': (d: ReadinessDetails) =>
    `${text(d, 'url')} answers with the older X-RateLimit-* headers, not the standard RateLimit ones.`,
  'rate_limit.graphql': (d: ReadinessDetails) =>
    `The GraphQL endpoint ${text(d, 'url')} answers with rate-limit headers.`,
  'rate_limit.documented': () =>
    'The API description declares rate-limit headers, but no answer the scan got carried them.',
  'rate_limit.none': () => 'No API answer carried rate-limit headers.',
  'auth_hint.found': (d: ReadinessDetails) =>
    `${text(d, 'url')} answers 401 with WWW-Authenticate: Bearer resource_metadata.`,
  'auth_hint.none': (d: ReadinessDetails) =>
    `None of the ${text(d, 'probed')} addresses called answered 401 with WWW-Authenticate: Bearer resource_metadata.`,
  'agent_auth_endpoints.none': () =>
    'No agent_auth endpoint is advertised, so there is nothing to reach.',
  'agent_auth_endpoints.reachable': (d: ReadinessDetails) =>
    `All ${text(d, 'count')} advertised agent_auth endpoints answer.`,
  'agent_auth_endpoints.stale': (d: ReadinessDetails) =>
    `The advertised ${text(d, 'field')} (${text(d, 'url')}) answers 404 or does not resolve.`,
  'walkthrough.no_auth_md': () => 'No /auth.md at the site root.',
  'walkthrough.complete': (d: ReadinessDetails) =>
    `From /auth.md an agent reaches protected-resource and authorization-server metadata, and agent_auth's identity_endpoint (${text(d, 'url')}).`,
  'walkthrough.no_agent_auth': () =>
    'Protected-resource and authorization-server metadata are both reachable, but no agent_auth block says where to register.',
  'walkthrough.breaks': () =>
    'The walkthrough breaks at discovery: protected-resource or authorization-server metadata is not reachable.',
  'nlweb.answers': () => 'The NLWeb /ask endpoint answers with NLWeb JSON.',
  'nlweb.sign_in': () => 'An /ask endpoint exists and asks for sign-in.',
  'nlweb.none': () => 'No NLWeb /ask endpoint answered.',
  'nlweb.streams': () =>
    'The /ask endpoint streams its answer as server-sent events.',
  'nlweb.no_stream': () => '/ask did not answer as a server-sent event stream.',
  'nlweb.stream_sign_in': () =>
    '/ask asks for sign-in, so streaming cannot be seen.',
  'onboarding.keyless': (d: ReadinessDetails) =>
    `The API answers without credentials (${text(d, 'calls')} calls): no sign-up step stands in an agent's way.`,
  'onboarding.none': () =>
    'The homepage describes no free tier, self-serve API keys or sandbox.',
  'onboarding.live': (d: ReadinessDetails) =>
    `Self-serve start described, and the sign-up at ${text(d, 'url')} answers.`,
  'onboarding.not_live': () =>
    'Self-serve start described, but no sign-up path the scan asked (/register, /signup, /api/v1/agents/register, /api/agents/register) answers.',
  'mcp.structured_errors': () =>
    'A bad request gets a JSON-RPC error with a code and a message.',
  'mcp.unstructured_errors': (d: ReadinessDetails) =>
    `${text(d, 'url')} did not answer a bad request with a JSON-RPC error carrying a code and a message.`,
  'mcp.resources_read': (d: ReadinessDetails) =>
    `${text(d, 'read')} of ${text(d, 'total')} resources read with a valid media type and content.`,
  'mcp.resources_broken': (d: ReadinessDetails) =>
    `None of the ${text(d, 'total')} resources read with a valid media type and content.`,
  'mcp_apps.found': (d: ReadinessDetails) =>
    `${text(d, 'resources')} MCP App views (ui:// resources), ${text(d, 'tools')} tools that render one.`,
  'mcp_apps.none': () => 'No MCP App views (ui:// resources).',
  'mcp_apps.ui_quality': () =>
    'Every view has the MCP App media type, a doctype and dark mode.',
  'mcp_apps.ui_quality_none': () =>
    'No view has the MCP App media type, a doctype or dark mode.',
  'mcp_view.public': () => 'Every view loads as HTML with no sign-in wall.',
  'mcp_view.gated': (d: ReadinessDetails) =>
    `The view ${text(d, 'uri')} is not public HTML: no doctype, a sign-in form, or an answer other than 200 HTML.`,
  'mcp_view.default_csp': (d: ReadinessDetails) =>
    `None of the ${text(d, 'views')} views declares _meta.ui.csp, so hosts apply their restrictive default policy.`,
  'a2ui.mcp_apps': (d: ReadinessDetails) =>
    `${text(d, 'resources')} MCP App views render UI inside the conversation.`,
  'lookup.failed': (d: ReadinessDetails) =>
    `Looking the company up on ${text(d, 'source')} failed: ${causeOf(d)}.`,
  'lookup.not_asked': (d: ReadinessDetails) =>
    `The scan did not look the company up on ${text(d, 'source')}: ${causeOf(d)}.`,
  'search.developer_found': (d: ReadinessDetails) =>
    `A search by name found ${text(d, 'types')} on the site, across ${text(d, 'pages')} page(s).`,
  'search.developer_untyped': (d: ReadinessDetails) =>
    `A search by name found ${text(d, 'pages')} page(s) on the site, none a recognisable developer resource (API docs, OpenAPI spec, MCP server, auth docs, developer portal, SDK documentation).`,
  'search.developer_not_on_site': (d: ReadinessDetails) =>
    `A search by name for the company's developer resources found no page on ${text(d, 'domain')}.`,
  'brand_search.top': (d: ReadinessDetails) =>
    `${text(d, 'domain')} ranks #${text(d, 'rank')} in a search for "${text(d, 'query')}".`,
  'brand_search.low_repeated': (d: ReadinessDetails) =>
    `${text(d, 'domain')} ranks #${text(d, 'rank')} in a search for "${text(d, 'query')}" and appears ${text(d, 'count')} times in the top ${text(d, 'results')}.`,
  'brand_search.low': (d: ReadinessDetails) =>
    `${text(d, 'domain')} ranks only #${text(d, 'rank')} in a search for "${text(d, 'query')}".`,
  'brand_search.absent': (d: ReadinessDetails) =>
    `${text(d, 'domain')} is not among the top ${text(d, 'results')} results of a search for "${text(d, 'query')}".`,
  'wikipedia.both': (d: ReadinessDetails) =>
    `Wikipedia's "${text(d, 'article')}" and Wikidata's ${text(d, 'item')} both point to ${text(d, 'domain')}.`,
  'wikipedia.wikidata_only': (d: ReadinessDetails) =>
    `Wikidata's ${text(d, 'item')} (${text(d, 'label')}) names ${text(d, 'domain')} as its official website; no Wikipedia article found for "${text(d, 'search')}" links to it.`,
  'wikipedia.wikipedia_only': (d: ReadinessDetails) =>
    `Wikipedia's "${text(d, 'article')}" links to ${text(d, 'domain')}; no Wikidata entity found for "${text(d, 'search')}" names it as its official website.`,
  'wikipedia.none': (d: ReadinessDetails) =>
    `No Wikipedia article or Wikidata entity found for "${text(d, 'search')}" points to ${text(d, 'domain')}.`,
  'cli.npm_package': (d: ReadinessDetails) =>
    `CLI package found on npm: ${text(d, 'name')}.`,
  'cli.llms_mention': () => 'CLI tool mentioned in llms.txt.',
  'cli.none': () => 'No CLI tool found.',
  'mcp_registry.verified': (d: ReadinessDetails) =>
    `Listed and tied to the company: ${text(d, 'entries')}.`,
  'packages.found': (d: ReadinessDetails) =>
    `${text(d, 'registry')} package found: ${text(d, 'name')} ("${text(d, 'description')}").`,
  'packages.none': (d: ReadinessDetails) =>
    `No npm package the company publishes, and no PyPI project named ${text(d, 'brand')} tied to the company.`,
  'skills_sh.listed': (d: ReadinessDetails) =>
    `${text(d, 'count')} skill(s) published on skills.sh by ${text(d, 'owner')}, ${text(d, 'installs')} installs in all.`,
  'skills_sh.none': (d: ReadinessDetails) =>
    `No skills on skills.sh published by ${text(d, 'brand')}; ${text(d, 'others')} skills by others mention it, and only the company's own count.`,
  'skills_sh.rich': (d: ReadinessDetails) =>
    `${text(d, 'count')} skills on skills.sh, ${text(d, 'installs')} installs in all.`,
  'skills_sh.limited': (d: ReadinessDetails) =>
    `Only ${text(d, 'count')} skill(s) on skills.sh (${text(d, 'installs')} installs); the method looks for 5 or more.`,
  'pap.none': () =>
    'No Personal Agent Protocol file (/.well-known/poppy.json) is published, so this does not apply.',
  'pap.unreadable': (d: ReadinessDetails) =>
    `The site's Personal Agent Protocol file could not be read: ${causeOf(d)}.`,
  'pap.unusable': () =>
    '/.well-known/poppy.json is not a JSON object, so agents cannot use it; the discovery check says so.',
  'pap.met': (d: ReadinessDetails) =>
    `All ${text(d, 'met')} PAP requirements that apply are met.` +
    (d.not_measured === undefined
      ? ''
      : ` Not measured: ${String(d.not_measured)}.`),
  'pap.unmet': (d: ReadinessDetails) =>
    `Not met: ${text(d, 'failed')}.` +
    (d.not_measured === undefined
      ? ''
      : ` Not measured: ${String(d.not_measured)}.`),
  'pap.advisory': (d: ReadinessDetails) =>
    `${text(d, 'met')} PAP requirements met; to improve: ${text(d, 'advice')}.`,
  'pap.disagrees': (d: ReadinessDetails) =>
    `poppy.json disagrees with the site's other agent files: ${text(d, 'failed')}.`,
  'pap.not_measured': (d: ReadinessDetails) =>
    `Nothing here could be measured: ${text(d, 'not_measured')}.`,
  'pap.not_applicable': (d: ReadinessDetails) =>
    `None of these PAP requirements applies: ${text(d, 'not_applicable')}.`,
  'pap.needs_post': (d: ReadinessDetails) =>
    `Checking these endpoints needs requests the scan never sends, since it only reads (GET and OPTIONS): ${text(d, 'not_asked')}.`,
  'webmcp_rows.no_tools': () => 'No WebMCP tools to grade.',
  'webmcp_rows.hints_not_recorded': () =>
    "This scan did not keep the tools' hints; the next scan reads them.",
  'webmcp_rows.schemas_valid': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} input schemas are valid JSON Schema.`,
  'webmcp_rows.schemas_invalid': (d: ReadinessDetails) =>
    `${text(d, 'invalid')} of ${text(d, 'tools')} input schemas are not valid JSON Schema: ${text(d, 'names')}.`,
  'webmcp_rows.schemas_unread': (d: ReadinessDetails) =>
    `Some input schemas are too large or nested too deep to check: ${text(d, 'names')}.`,
  'webmcp_rows.schemas_described': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} tools and their parameters are described, within Chrome's size guidance.`,
  'webmcp_rows.schemas_thin': (d: ReadinessDetails) =>
    `${text(d, 'thin')} of ${text(d, 'tools')} tool schemas are harder for an agent to use than they need to be: ${text(d, 'name')} has ${text(d, 'shortfall')}.`,
  'webmcp_rows.handlers_not_visible': () =>
    "Whether each tool's execute handler does something is not visible to the browser read: Chrome lists a tool's definition without its handler.",
  'webmcp_rows.entry_point_not_visible': () =>
    'Whether the tools register on document.modelContext or the deprecated navigator.modelContext is not visible to the browser read: Chrome lists the tools, not the call that registered them.',
  'webmcp_rows.names_clear': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} tool names are short, lead with a verb and follow one convention.`,
  'webmcp_rows.names_unclear': (d: ReadinessDetails) =>
    `Of ${text(d, 'tools')} tool names: ${text(d, 'problems')}.`,
  'webmcp_rows.no_read_tools': () =>
    'No tool name reads like a read, so there is no readOnlyHint to expect.',
  'webmcp_rows.read_hints': (d: ReadinessDetails) =>
    `All ${text(d, 'reads')} tools named like reads declare readOnlyHint: true.`,
  'webmcp_rows.read_hints_missing': (d: ReadinessDetails) =>
    `${text(d, 'missing')} of ${text(d, 'reads')} tools named like reads do not declare readOnlyHint: true: ${text(d, 'names')}.`,
  'webmcp_rows.no_hints': () => 'No tool declares hints to compare.',
  'webmcp_rows.hints_agree': (d: ReadinessDetails) =>
    `No tool claims to be read-only while its name or description says it writes (${text(d, 'declared')} tools with hints checked).`,
  'webmcp_rows.hints_contradicted': (d: ReadinessDetails) =>
    `${text(d, 'contradicted')} tool(s) declare readOnlyHint: true while the name or description says it writes: ${text(d, 'names')}.`,
  'webmcp_rows.no_others_text_tools': () =>
    'No tool name suggests it returns text other people wrote, so there is nothing to flag as untrusted.',
  'webmcp_rows.untrusted_hints': (d: ReadinessDetails) =>
    `All ${text(d, 'expected')} tools that look like they return text other people wrote declare untrustedContentHint.`,
  'webmcp_rows.untrusted_hints_missing': (d: ReadinessDetails) =>
    `${text(d, 'missing')} of ${text(d, 'expected')} tools that look like they return text other people wrote do not declare untrustedContentHint: ${text(d, 'names')}.`,
  'webmcp_rows.no_consequential_tools': () =>
    'No tool name reads like a significant action (a purchase, booking, payment, transfer, deletion, send or publish), so there is no consequentialHint to expect.',
  'webmcp_rows.consequential_hints': (d: ReadinessDetails) =>
    `All ${text(d, 'expected')} tools named like significant actions declare consequentialHint: true.`,
  'webmcp_rows.consequential_hints_missing': (d: ReadinessDetails) =>
    `${text(d, 'missing')} of ${text(d, 'expected')} tools named like significant actions do not declare consequentialHint: true: ${text(d, 'names')}.`,
  'webmcp_rows.category_unknown': () =>
    "Whether the tools cover the core flow for this kind of site needs the site's category, which this scan does not decide.",
  'mcp.instructions': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} sends ${text(d, 'characters')} characters of instructions when an agent connects.`,
  'mcp.instructions_short': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} sends only ${text(d, 'characters')} characters of instructions; 100 or more say what it is for and how its tools fit together.`,
  'mcp.instructions_none': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} sends no instructions when an agent connects.`,
  'mcp.too_few_described': (d: ReadinessDetails) =>
    `Only ${text(d, 'described')} tool(s) have a description, so there are none to tell apart.`,
  'mcp.tools_distinct': (d: ReadinessDetails) =>
    `Each of the ${text(d, 'described')} described tools is set apart from the others by its name or description.`,
  'mcp.tools_mistakable': (d: ReadinessDetails) =>
    `${text(d, 'distinct')} of ${text(d, 'described')} described tools are set apart from the others; ${text(d, 'tool')} and ${text(d, 'other')} share most of their description and their names do not tell them apart.`,
  'mcp.output_schemas': (d: ReadinessDetails) =>
    `${text(d, 'declared')} of ${text(d, 'tools')} tools declare an output schema that describes their result.`,
  'mcp_apps.no_checkout_tool': () =>
    'No checkout or cart tool on the MCP server.',
  'mcp_apps.checkout_no_view': (d: ReadinessDetails) =>
    `${text(d, 'count')} checkout or cart tool(s) (${text(d, 'tools')}) render no MCP Apps view.`,
  'mcp_apps.checkout_no_handoff': (d: ReadinessDetails) =>
    `${text(d, 'tool')} render(s) a view (${text(d, 'uri')}) that neither opens the payment page with ui/open-link nor calls a checkout or payment tool.`,
  'mcp_apps.checkout_handoff': (d: ReadinessDetails) =>
    `${text(d, 'tool')} renders a view (${text(d, 'uri')}) that hands the person off to pay.`,
  'noindex.none': () =>
    'No noindex on the homepage: no robots, googlebot or bingbot meta tag and no X-Robots-Tag header hides it from search.',
  'noindex.found': (d: ReadinessDetails) =>
    `The homepage tells search engines not to index it (${text(d, 'source')}).`,
  'noindex.other_host': (d: ReadinessDetails) =>
    `The homepage redirects to another host, ${text(d, 'host')}, which tells search engines not to index it (${text(d, 'source')}); whether that page is the real homepage cannot be told, so this is not scored.`,
  'noindex.search_bots_blocked': () =>
    'robots.txt keeps OAI-SearchBot, Claude-SearchBot and PerplexityBot off the homepage, so they never read its tags; the robots.txt checks score that block.',
  'noindex.homepage_unread': (d: ReadinessDetails) =>
    `The homepage was not read (${causeOf(d)}), so whether it hides itself from search cannot be told.`,
  'content_start.near_top': (d: ReadinessDetails) =>
    `Main content starts within the first 5,000 characters of text on all ${text(d, 'pages')} measured pages (latest after ${text(d, 'characters')} characters, on ${text(d, 'url')}).`,
  'content_start.late': (d: ReadinessDetails) =>
    `Main content starts late on ${text(d, 'late')} of ${text(d, 'pages')} measured pages; on ${text(d, 'url')} it starts after ${text(d, 'characters')} characters of text. Agents that cut a page early lose it.`,
  'content_start.no_main': () =>
    'No page marks its main content (a main element or an article), so there is no start position to read.',
  'wallet.reachable': (d: ReadinessDetails) =>
    `The UCP checkout declares a wallet an agent can pay with (${text(d, 'wallets')}), served at ${text(d, 'url')}.`,
  'wallet.mcp_unread': (d: ReadinessDetails) =>
    `The UCP checkout declares ${text(d, 'wallets')} and is served over MCP at ${text(d, 'url')}, whose tools this scan did not list, so whether an agent can reach a checkout tool there cannot be told.`,
  'wallet.unreachable': (d: ReadinessDetails) =>
    `The UCP profile declares ${text(d, 'wallets')}, but on no checkout an agent can reach: no checkout capability with a REST service or checkout tools on its MCP server.`,
  'method.no_check': () =>
    'The engine has no code for this check yet, so it is not checked.',
  'payments.partial': (d: ReadinessDetails) =>
    `Supported at ${text(d, 'url')}, short of full depth: missing ${text(d, 'missing')}.`,
  'payments.unearned': (d: ReadinessDetails) =>
    `Found ${text(d, 'found')}, which earns no points; no way for an agent to pay earned any, so payments are not scored.`,
  'payments.unread': () =>
    'The reads that tell whether agents can pay this way got no answer, so it cannot be told.',
  'ard.valid_legacy': (d: ReadinessDetails) =>
    `Catalog at ${text(d, 'url')} with ${text(d, 'entries')} entries, served at the legacy path; the canonical ARD path is /.well-known/ard.json.`,
  'ard.invalid_legacy': (d: ReadinessDetails) =>
    `The catalog at ${text(d, 'url')} is present but invalid: ${text(d, 'problem')}. It is served at the legacy path; the canonical ARD path is /.well-known/ard.json.`,
  'ard.side_channel': (d: ReadinessDetails) =>
    `Catalog entries are published only at ${text(d, 'url')} (a robots.txt Agentmap or the homepage's JSON-LD), where ARD does not require an agent resolving the domain to look.`,
  'ai_catalog.invalid': (d: ReadinessDetails) =>
    `/.well-known/ai-catalog.json is present but invalid: ${text(d, 'problem')}.`,
  'ard_entries.unparsed': (d: ReadinessDetails) =>
    `The catalog at ${text(d, 'url')} has no entries to validate (${text(d, 'problem')}), as ARD discovery reports.`,
  'ard_trust.incomplete': (d: ReadinessDetails) =>
    `Trust manifests are present but none is complete: ${text(d, 'problems')}.`,
  'agents_md.found': () => 'Agent discovery file found at /agents.md.',
  'skills_index.empty': () =>
    'The Agent Skills index at /.well-known/agent-skills/index.json lists no skills.',
  'branding.no_server': () =>
    'No MCP server detected, so there is no registry branding to read.',
  'mcp_discovery.catalog': (d: ReadinessDetails) =>
    `The MCP server card ${text(d, 'url')} is listed in the site's catalog.`,
  'mcp_discovery.server_card': (d: ReadinessDetails) =>
    `The MCP server card is served beside the server at ${text(d, 'url')}.`,
  'mcp_discovery.redirect': (d: ReadinessDetails) =>
    `/.well-known/mcp redirects to the MCP server at ${text(d, 'url')}.`,
  'mcp_discovery.unlisted': (d: ReadinessDetails) =>
    `MCP server at ${text(d, 'url')}, but no server card for it is listed in /.well-known/ai-catalog.json or served where MCP clients look.`,
  'webmcp.graded': (d: ReadinessDetails) =>
    `The page registers ${text(d, 'tools')} WebMCP tools, graded ${text(d, 'grade')}/100 on the WebMCP rows the scan could judge (${text(d, 'rows')}).`,
  'webmcp.unreadable': (d: ReadinessDetails) =>
    `The page registers ${text(d, 'tools')} WebMCP tools, but none of their schemas could be read.`,
  'webmcp.declarative_only': (d: ReadinessDetails) =>
    `The page declares ${text(d, 'declarations')} WebMCP form tools but registers none with registerTool(); declarative forms earn no points.`,
  'search.docs_found': (d: ReadinessDetails) =>
    `In a search for the API docs, the company's docs came up at #${text(d, 'rank')} (${text(d, 'url')}).`,
  'search.docs_missing': (d: ReadinessDetails) =>
    `In a search for the API docs, none of the ${text(d, 'results')} results is the company's own docs.`,
  'search.docs_and_tools': (d: ReadinessDetails) =>
    `In a search for the API docs, the company's docs: ${text(d, 'docs')}. Its MCP server, SDK or CLI: ${text(d, 'tools')}.`,
  'mcp_registry.no_server': () =>
    'No MCP server detected, and no registry listing of the company found.',
  'mcp_registry.not_looked': () =>
    'None of the official MCP Registry, npm or PyPI answered, so a listing could not be looked for.',
  'mcp_registry.none': (d: ReadinessDetails) =>
    `No verified listing in ${text(d, 'searched')}: no MCP Registry server under the company's domain, and no npm or PyPI package of the company's that runs as an MCP server.`,
  'cli.homebrew_formula': (d: ReadinessDetails) =>
    `CLI found on Homebrew: ${text(d, 'name')}.`,
  'agents.unverified': (d: ReadinessDetails) =>
    `No AI agent could be tested on the homepage (${text(d, 'unverified')}): a rate limit, server error, 404, timeout, or no request sent.`,
  'not_found.refused': (d: ReadinessDetails) =>
    `An address that does not exist answers HTTP ${text(d, 'status')} instead of 404 or 410: agents get a refusal, not "not found".`,
  'not_found.soft_markdown': () =>
    'An address that does not exist answers 200 with a Markdown not-found body; return the same body with a 404 status.',
  'pricing_md.no_heading': (d: ReadinessDetails) =>
    `${text(d, 'url')} (${text(d, 'lines')} lines) does not open with a # heading; start it with a # title so agents read it as Markdown.`,
  'llms.truncated': (d: ReadinessDetails) =>
    `llms.txt is ${text(d, 'characters')} characters long; agents cut it at 100,000, so the links after the cut are never read.`,
  'robots.html': () =>
    'robots.txt answers with a web page, so crawlers find no policy in it.',
  'content.no_homepage': (d: ReadinessDetails) =>
    `The homepage gave no page to read without JavaScript (${causeOf(d)}).`,
  'content.little_text_static': (d: ReadinessDetails) =>
    `The homepage has little text without JavaScript (${text(d, 'characters')} characters), though nothing in it shows it needs JavaScript to render.`,
  'content.form_homepage': (d: ReadinessDetails) =>
    `The homepage is a form with little text (${text(d, 'characters')} characters); all ${text(d, 'sampled')} other pages read have text without JavaScript.`,
  'content.thin_pages': (d: ReadinessDetails) =>
    `${text(d, 'thin')} of ${text(d, 'sampled')} other pages read have almost no text without JavaScript, such as ${text(d, 'url')}.`,
  'instruction.llms': () => 'llms.txt says when to use the site.',
  'instruction.skill': (d: ReadinessDetails) =>
    `The Agent Skill "${text(d, 'name')}" says when to use it: "${text(d, 'description').slice(0, 120)}".`,
  'instruction.agents_md': () => '/agents.md says when to use the site.',
  'instruction.agents_md_no_guidance': () =>
    '/agents.md is published but does not say when to use the site.',
  'instruction.none': () =>
    'No llms.txt, Agent Skill or /agents.md says when to use the site.',
  'auth_gate.none_sampled': () => 'No content page was sampled to look at.',
  'auth_gate.mostly_gated': (d: ReadinessDetails) =>
    `${text(d, 'gated')} of ${text(d, 'pages')} sampled pages answer 401 or 403, such as ${text(d, 'url')}.`,
  'auth_gate.some_gated': (d: ReadinessDetails) =>
    `${text(d, 'gated')} of ${text(d, 'pages')} sampled pages answer 401 or 403 and ${text(d, 'walls')} show a sign-in wall, such as ${text(d, 'url')}.`,
  'auth_gate.public': (d: ReadinessDetails) =>
    `All ${text(d, 'pages')} sampled pages are publicly readable.`,
  'mcp.registry_package': (d: ReadinessDetails) =>
    `No live MCP server answered; the company publishes one as a package: ${text(d, 'entries')}.`,
  'mcp.registry_listing': (d: ReadinessDetails) =>
    `No live MCP server answered; one is listed in a registry: ${text(d, 'entries')}.`,
  'mcp.only_2026': (d: ReadinessDetails) =>
    `The MCP server at ${text(d, 'url')} speaks only the 2026-07-28 revision, which this is not read from yet.`,
  'mcp.annotations_accuracy': (d: ReadinessDetails) =>
    `Declared annotations grade ${text(d, 'grade')}/100 across the ${text(d, 'judged')} tools whose names say they read, write or delete.`,
  'mcp.descriptions': (d: ReadinessDetails) =>
    `All ${text(d, 'tools')} tools have descriptions of 20 characters or more.`,
  'mcp.descriptions_short': (d: ReadinessDetails) =>
    `None of the ${text(d, 'tools')} tools has a description of 20 characters or more.`,
  'mcp.parameters_documented': (d: ReadinessDetails) =>
    `${text(d, 'tools')} tools have parameter schemas, ${text(d, 'required')} with required fields; ${text(d, 'described')}% of parameters carry a description and ${text(d, 'typed')}% a type.`,
  'mcp.tool_list': (d: ReadinessDetails) =>
    `The MCP server lists ${text(d, 'tools')} tools, about ${text(d, 'tokens')} tokens of an agent's context (${text(d, 'perTool')} a tool; up to 400 a tool earns full credit).`,
  'mcp.output_schema_broken': (d: ReadinessDetails) =>
    `The outputSchema of ${text(d, 'name')} does not compile (an invalid schema, or a $ref to a definition it does not contain), so clients on the official TypeScript SDK 1.x reject the whole tool list.`,
  'mcp.probe_out_of_time': () =>
    'The scan ran out of time before the bad request could be sent.',
  'mcp.resources_empty_listing': (d: ReadinessDetails) =>
    `${text(d, 'url')} offers resources but lists none, so none can be read.`,
  'mcp_auth.other_credential': () =>
    'The MCP server refuses requests without a 401 challenge and publishes no OAuth metadata: it uses another kind of credential.',
  'mcp_oauth.resource_mismatch': (d: ReadinessDetails) =>
    `Protected resource metadata was found for ${text(d, 'url')}, but its resource names ${text(d, 'resource')}; it must name the exact endpoint (RFC 9728). If both remain in use, publish separate metadata for each.`,
  'mcp_apps.view_uri_unreadable': (d: ReadinessDetails) =>
    `A tool names the view ${text(d, 'uri')}, which is outside ui:// or which the server does not return.`,
  'mcp_apps.visibility_invalid': (d: ReadinessDetails) =>
    `The tool ${text(d, 'tool')} declares a _meta.ui.visibility that is not an array of "model" and "app".`,
  'mcp_view.auth_wall': (d: ReadinessDetails) =>
    `The view ${text(d, 'uri')} answers ${text(d, 'status')}: it is behind sign-in.`,
  'mcp_view.unreadable': (d: ReadinessDetails) =>
    `No MCP App view could be read; the server did not return ${text(d, 'uri')}.`,
  'mcp_view.specific_csp': (d: ReadinessDetails) =>
    `${text(d, 'declared')} of ${text(d, 'views')} views declare _meta.ui.csp, each with specific origins only.`,
  'mcp_view.loose_csp': (d: ReadinessDetails) =>
    `The view ${text(d, 'uri')} allows any host (a bare *, a wildcard host or a scheme alone) in ${text(d, 'groups')} of its _meta.ui.csp groups.`,
  'card.none_for_server': (d: ReadinessDetails) =>
    `No MCP server card found for ${text(d, 'url')}.`,
  'card.no_tools': (d: ReadinessDetails) =>
    `MCP server card at ${text(d, 'url')}, without the extension's $schema and without a tools[] list.`,
  'card.extra_tools': (d: ReadinessDetails) =>
    `MCP server card at ${text(d, 'url')} lists tools the server does not have: ${text(d, 'extra')}.`,
  'public_api.nlweb': (d: ReadinessDetails) =>
    `The NLWeb endpoint ${text(d, 'url')} answers (HTTP ${text(d, 'status')}).`,
  'public_api.key_required': (d: ReadinessDetails) =>
    `The API description at ${text(d, 'url')} marks every operation as needing a key, as agent access expects.`,
  'sandbox.no_live_surface': () =>
    'No live API or MCP server answered, so a sandbox does not apply.',
  'prm.no_live_surface': () =>
    'No live API or MCP server answered, so protected resource metadata does not apply.',
  'oauth.authorize_endpoint': (d: ReadinessDetails) =>
    `An OAuth authorization endpoint answers at ${text(d, 'url')}.`,
  'agent_auth_endpoints.some': (d: ReadinessDetails) =>
    `${text(d, 'count')} of ${text(d, 'advertised')} advertised agent_auth endpoints answer; ${text(d, 'field')} (${text(d, 'url')}) does not.`,
  'nlweb.refused_undescribed': (d: ReadinessDetails) =>
    `/ask refused the request (HTTP ${text(d, 'status')}) and the API description does not list /ask, so the refusal shows no NLWeb endpoint.`,
  'schema.unparsed': (d: ReadinessDetails) =>
    `An OpenAPI description at ${text(d, 'url')} was found but could not be parsed.`,
  'function_calling.unparsed': (d: ReadinessDetails) =>
    `An OpenAPI description at ${text(d, 'url')} was found but could not be parsed to check function calling.`,
  'function_calling.none': (d: ReadinessDetails) =>
    `None of ${text(d, 'operations')} operations has an operationId or typed inputs.`,
  'idempotency.read_only': () =>
    'The API description declares only read operations, so there is nothing to retry safely.',
  'async.read_only': () =>
    'The API description declares only read operations, so nothing runs long enough to need a 202.',
  'response_schema.most': (d: ReadinessDetails) =>
    `${text(d, 'typed')} of ${text(d, 'operations')} operations (${text(d, 'percent')}%) declare typed response schemas.`,
  'response_schema.some': (d: ReadinessDetails) =>
    `Only ${text(d, 'typed')} of ${text(d, 'operations')} operations (${text(d, 'percent')}%) declare typed response schemas.`,
  'response_schema.none': (d: ReadinessDetails) =>
    `None of ${text(d, 'operations')} operations declares a typed response schema.`,
  'pagination.cursor': (d: ReadinessDetails) =>
    `The API description pages with a cursor (${text(d, 'field')}).`,
  'pagination.offset': (d: ReadinessDetails) =>
    `The API description pages by offset or page number (${text(d, 'field')}), not by cursor.`,
  'pagination.none': () => 'No pagination fields in the API description.',
  'bot_directory.no_keys': () =>
    'The Web Bot Auth directory has no keys array.',
  'bot_directory.incomplete_keys': (d: ReadinessDetails) =>
    `The Web Bot Auth directory lists ${text(d, 'ed25519')} Ed25519 keys of ${text(d, 'keys')}, but not every key has kid, nbf and exp.`,
  'agent_auth.only_resource': () =>
    'Only protected resource metadata is published; the specification calls for authorization server metadata too.',
  'agent_auth.incomplete': (d: ReadinessDetails) =>
    `agent_auth is published but names no identity_endpoint or no identity types (skill: ${text(d, 'skill')}).`,
  'graphql.introspection_disabled': () =>
    'The GraphQL endpoint answers introspection with errors: it is turned off.',
  'graphql.no_endpoint': () =>
    'The GraphQL address answered with JSON that is not a GraphQL answer.',
  'graphql.paged_arguments': (d: ReadinessDetails) =>
    `Fields page with first/after or last/before arguments (${text(d, 'connections')} Connection types).`,
  'graphql.job_pattern': (d: ReadinessDetails) =>
    `The schema follows long work with ${text(d, 'type')}.`,
  'graphql.no_job_pattern': () =>
    'No Job or Task type with a status field, and no subscription for progress.',
  'auth_md.plain_text': (d: ReadinessDetails) =>
    `auth.md is served as text/plain (${text(d, 'characters')} characters); text/markdown is preferred.`,
  'auth_md.short': (d: ReadinessDetails) =>
    `auth.md is short (${text(d, 'characters')} characters).`,
  'auth_md.non_support': (d: ReadinessDetails) =>
    `auth.md says agentic registration is not supported: an honest disclosure (${text(d, 'sections')} of 8 walkthrough sections).`,
  'ax.native_controls': (d: ReadinessDetails) =>
    `${text(d, 'native')} native controls and ${text(d, 'soup')} clickable div or span elements (${text(d, 'percent')}% native).`,
  'ax.div_soup': (d: ReadinessDetails) =>
    `Only ${text(d, 'percent')}% of controls are native: ${text(d, 'soup')} clickable div or span elements agents cannot target by role.`,
  'ax.no_form_controls': () => 'The entry page has no form fields.',
  'ax.forms_labelled': (d: ReadinessDetails) =>
    `${text(d, 'labelled')} of ${text(d, 'fields')} form fields have a label (${text(d, 'percent')}%).`,
  'ax.forms_unlabelled': (d: ReadinessDetails) =>
    `Only ${text(d, 'labelled')} of ${text(d, 'fields')} form fields have a label (${text(d, 'percent')}%); placeholders are not labels.`,
  'ax.hidden_instructions': (d: ReadinessDetails) =>
    `Hidden text addresses AI agents with instructions: "${text(d, 'text')}".`,
  'ax.no_hidden_instructions': () =>
    'No hidden instruction text in accessibility attributes or off-screen content.',
} as const satisfies Readonly<
  Record<string, (details: ReadinessDetails) => string>
>;

export type ReasonCode = keyof typeof DETAIL_SENTENCES;

type Sentences = Readonly<
  Record<string, ((d: ReadinessDetails) => string) | undefined>
>;

/**
 * Method 2's words for the reasons whose sentence now needs a detail a
 * method-2 result never recorded: the checks began recording it with method 3.
 * A stored scan keeps the method it was scored by, so its result is worded
 * with that method's sentence.
 */
const METHOD_2_SENTENCES = {
  'ard.invalid': (d: ReadinessDetails) =>
    `The catalog at ${text(d, 'url')} is not valid.`,
  'ard_entries.some_invalid': (d: ReadinessDetails) =>
    `${text(d, 'valid')} of ${text(d, 'entries')} catalog entries are complete and anchored to the site.`,
  'skills_v2.verified': (d: ReadinessDetails) =>
    `Index v0.2.0; the digest of "${text(d, 'name')}" matches what it serves.`,
  'function_calling.compatible': (d: ReadinessDetails) =>
    `All ${text(d, 'operations')} operations have an operationId to call them by.`,
  'function_calling.partial': (d: ReadinessDetails) =>
    `${text(d, 'named')} of ${text(d, 'operations')} operations have an operationId to call them by.`,
} as const satisfies Partial<
  Record<ReasonCode, (details: ReadinessDetails) => string>
>;

/**
 * The sentence for a reason recorded under a scoring method. A reason with
 * none is our bug.
 */
export function detailSentence(
  reasonCode: string,
  details: ReadinessDetails,
  method: ReadinessMethod,
): string {
  const sentence =
    (method === 2
      ? (METHOD_2_SENTENCES as Sentences)[reasonCode]
      : undefined) ?? (DETAIL_SENTENCES as Sentences)[reasonCode];
  if (!sentence)
    throw new DetailSentenceError(`no sentence for the reason ${reasonCode}`);
  return sentence(details);
}
