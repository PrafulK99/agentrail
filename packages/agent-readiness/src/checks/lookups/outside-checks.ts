import {
  type Observation,
  type ReadinessLookupSource,
  type ReadinessLookupSources,
  type ReadinessMcpRegistryAnswer,
  type ReadinessLookups,
} from '@agentrail/readiness-contracts';
import { onSite } from '@agentrail/readiness-contracts/site';

import { catalogById, type CatalogId } from '../../catalog.js';
import type { Check, CheckOutcome, EngineInput } from '../../domain/outcome.js';
import { servers } from '../agent-interfaces/mcp-checks.js';
import { llmsTxtRead } from '../foundations/site-file-checks.js';
import { body, successful } from '../foundations/http.js';
import { parseMarkdown } from '../foundations/markdown.js';
import { pageFacts } from '../pages/page-facts.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  readablePages,
  warning,
} from '../outcomes.js';

/**
 * The checks that read what outside sources said about the company
 * (`lookups.json`), not the site itself. A check that needs a source whose
 * lookup failed is couldn't-check, with that source's cause: a failure is
 * never turned into a pass, a fail or a default. A source the scan never
 * asked (one scored without its lookups) leaves the check couldn't-check
 * too, out of the score: nothing was asked, so nothing failed.
 *
 * Rules are the method's (contract 1.27.0): its published descriptions,
 * and where those state no rule, what its published verdicts for 24 sites on
 * 2026-10-11 show. Each threshold below says which.
 */

/** How a source is named in a detail sentence. */
export const LOOKUP_SOURCE_NAMES: Readonly<
  Record<ReadinessLookupSource, string>
> = {
  'brand-search': 'web search',
  'developer-search': 'web search',
  'tools-search': 'web search',
  wikipedia: 'Wikipedia',
  wikidata: 'Wikidata',
  npm: 'npm',
  'npm-bin': 'npm',
  pypi: 'PyPI',
  'pypi-mcp': 'PyPI',
  homebrew: 'Homebrew',
  go: 'Go packages',
  'mcp-registry': 'the MCP Registry',
  'mcp-so': 'mcp.so',
  'skills-sh': 'skills.sh',
  'chatgpt-apps': 'the ChatGPT app directory',
  github: 'GitHub',
  'agentid-directory': "AgentID's directory",
};

type Answers<S extends ReadinessLookupSource> = {
  readonly [K in S]: Extract<
    NonNullable<ReadinessLookupSources[K]>,
    { status: 'answered' }
  >['answer'];
};

/**
 * Why a source added after lookups were first stored is absent: the scan
 * was looked up before it was asked.
 */
const NOT_ASKED = 'not asked when this scan was looked up';

/** A source's stored outcome; a source older lookups lack is failed. */
function sourceOf<S extends ReadinessLookupSource>(
  lookups: ReadinessLookups,
  source: S,
): NonNullable<ReadinessLookupSources[S]> {
  return lookups.sources[source] ?? { status: 'failed', cause: NOT_ASKED };
}

/**
 * The answers of the sources a check needs, or the check couldn't-check
 * with the first failed source's cause.
 */
function needing<S extends ReadinessLookupSource>(
  id: CatalogId,
  input: EngineInput,
  sources: readonly S[],
  judge: (
    answers: Answers<S>,
    subject: ReadinessLookups['subject'],
  ) => CheckOutcome,
): CheckOutcome {
  const answers: Partial<Record<S, unknown>> = {};
  for (const source of sources) {
    const lookup = sourceOf(input.lookups, source);
    if (lookup.status !== 'answered') return unreadLookup(id, source, lookup);
    answers[source] = lookup.answer;
  }
  return judge(answers as Answers<S>, input.lookups.subject);
}

/** A source's lookup that holds no answer, and why. */
interface UnreadLookup {
  readonly status: 'failed' | 'not_asked';
  readonly cause: string;
}

function unreadLookup(
  id: CatalogId,
  source: ReadinessLookupSource,
  { status, cause }: UnreadLookup,
): CheckOutcome {
  const details = { details: { source: LOOKUP_SOURCE_NAMES[source], cause } };
  // The scan was scored without its lookups: left out, not failed.
  if (status === 'not_asked')
    return judged(id, COULDNT_CHECK, 'lookup.not_asked', [], details);
  // A source added after this scan was looked up is no read at all either.
  if (cause === NOT_ASKED)
    return judged(id, COULDNT_CHECK, 'collection.not_observed', [], details);
  return judged(id, COULDNT_CHECK, 'lookup.failed', [], details);
}

/**
 * The GitHub account a repository or homepage URL is under, lower-cased; only
 * on github.com itself, in npm's repository forms (`git+https://`,
 * `git@github.com:`, `github:`).
 */
function githubAccount(address: string): string | null {
  const short = /^(?:github:|git@github\.com:)([^/\s#?]+)/i.exec(address);
  if (short?.[1]) return short[1].toLowerCase();
  let url: URL;
  try {
    url = new URL(address.replace(/^git\+/i, ''));
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  if (!['github.com', 'www.github.com'].includes(url.hostname.toLowerCase()))
    return null;
  return url.pathname.split('/')[1]?.toLowerCase() || null;
}

type NpmPackage = Answers<'npm'>['npm']['packages'][number];

/**
 * A package the company publishes. The method's recommendation names the
 * links an agent uses to tell an official package from a lookalike: the
 * package's homepage on the company's domain, its repository, or its
 * maintainers' email. Its verdicts also count a package named for the
 * company or under its scope, and a repository or homepage under the
 * company's GitHub account, whatever the package is named.
 */
export function companyPackage(
  pkg: NpmPackage,
  subject: ReadinessLookups['subject'],
): boolean {
  const brand = subject.brand.toLowerCase();
  const name = pkg.name.toLowerCase();
  return (
    name === brand ||
    name.startsWith(`@${brand}/`) ||
    (pkg.homepage !== null && onSite(pkg.homepage, subject.domain)) ||
    [pkg.homepage, pkg.repository].some(
      (link) => link !== null && githubAccount(link) === brand,
    ) ||
    pkg.maintainerOnDomain
  );
}

/**
 * The developer-resource types the method names, told from a result's
 * address and title. The method does not publish how it recognises them;
 * these patterns are ours, read from its published examples.
 */
const DEVELOPER_RESOURCES: readonly [string, RegExp][] = [
  ['OpenAPI spec', /openapi|swagger/i],
  ['MCP server', /\bmcp\b|model context protocol/i],
  ['auth docs', /oauth|authenticat|authoriz|api[-_ ]?keys?\b/i],
  ['SDK documentation', /\bsdks?\b|client librar/i],
  [
    'API docs',
    /\/api(?:[/-]|$)|\/reference\b|\bapi (?:docs|documentation|reference)\b/i,
  ],
  [
    'developer portal',
    /\/\/(?:developers?|dev|docs)\.|\/(?:developers?|docs)(?:\/|$)|\bdevelopers?\b/i,
  ],
];

/** Docs-type results: the developer-resource types that are documentation. */
const DOCS_TYPES = new Set([
  'OpenAPI spec',
  'auth docs',
  'API docs',
  'developer portal',
]);

/** The tools the second search looks for, told from a result's address and title. */
const TOOL_TYPES: readonly [string, RegExp][] = [
  ['MCP server', /\bmcp\b|model context protocol/i],
  ['SDK', /\bsdks?\b|client librar/i],
  ['CLI', /\bcli\b|command[- ]line/i],
];

/**
 * Where the site sends a reader: the hosts and GitHub accounts its homepage
 * and llms.txt link to.
 */
function siteLinks(input: EngineInput) {
  const hrefs: string[] = [];
  const home = entryPage(input.bundle);
  if (home && successful(home))
    hrefs.push(
      ...pageFacts(body(home), home.finalUrl).links.map((l) => l.href),
    );
  const llms = llmsTxtRead(input.bundle);
  if (llms.kind === 'text')
    for (const link of parseMarkdown(llms.text).links)
      if (URL.canParse(link, llms.file.finalUrl))
        hrefs.push(new URL(link, llms.file.finalUrl).href);
  const hosts = new Set<string>();
  const accounts = new Set<string>();
  for (const href of hrefs) {
    const account = githubAccount(href);
    if (account) accounts.add(account);
    else if (URL.canParse(href) && /^https?:$/u.test(new URL(href).protocol))
      hosts.add(new URL(href).hostname.toLowerCase());
  }
  return { hosts, accounts };
}

/**
 * Developer resource discoverability: two searches by product name, one for
 * its API docs, one for its MCP server, SDK or CLI. A result counts when it
 * is the product's own: on its domain, on a docs site its homepage or
 * llms.txt links to (example.dev for example.com), or, for the tools, a repo
 * in a GitHub account the site links to. The tools search counts only when
 * the product is known to have tools -- an MCP server the scan reached, or
 * an npm package of the company's -- and a tools page found by the docs
 * search counts too, as the method's verdicts show. Docs only: all points or none;
 * with tools: the docs two thirds, the tools one third.
 */
export const agenticSearchSpecific: Check = (input) =>
  needing(
    'agentic-search-specific',
    input,
    ['developer-search'],
    (answers, subject) => {
      const id = 'agentic-search-specific';
      const links = siteLinks(input);
      const own = (url: string) =>
        onSite(url, subject.domain) ||
        (URL.canParse(url) &&
          links.hosts.has(new URL(url).hostname.toLowerCase()));
      const docsResults = answers['developer-search'].results;
      const ranked = (results: readonly { url: string; title: string }[]) =>
        results.map((r, index) => ({ ...r, rank: index + 1 }));
      const docs =
        ranked(docsResults).find(
          (r) =>
            own(r.url) &&
            DEVELOPER_RESOURCES.some(
              ([type, pattern]) =>
                DOCS_TYPES.has(type) &&
                (pattern.test(r.url) || pattern.test(r.title)),
            ),
        ) ?? null;
      const npmBin = sourceOf(input.lookups, 'npm-bin');
      const hasTools =
        servers(input.bundle).length > 0 ||
        (npmBin.status === 'answered' && npmBin.answer.packages.length > 0);
      const points = catalogById.get(id)?.points ?? 0;
      if (!hasTools)
        return docs
          ? judged(id, PASSED, 'search.docs_found', [], {
              details: { rank: docs.rank, url: docs.url },
            })
          : judged(id, FAILED, 'search.docs_missing', [], {
              details: { results: docsResults.length },
            });
      const toolPage = (r: { url: string; title: string }) =>
        (own(r.url) &&
          TOOL_TYPES.some(([, p]) => p.test(r.url) || p.test(r.title))) ||
        links.accounts.has(githubAccount(r.url) ?? '');
      const tools = sourceOf(input.lookups, 'tools-search');
      const toolResults =
        tools.status === 'answered' ? tools.answer.results : [];
      const inTools = ranked(toolResults).find(toolPage);
      const inDocs = ranked(docsResults).find(toolPage);
      const found = inTools
        ? { ...inTools, search: 'tools' }
        : inDocs
          ? { ...inDocs, search: 'docs' }
          : null;
      // No tools page, and the tools search was not run: it may hold one.
      if (!found && tools.status !== 'answered')
        return unreadLookup(id, 'tools-search', tools);
      const earned = (docs ? (points * 2) / 3 : 0) + (found ? points / 3 : 0);
      const details = {
        docs: docs
          ? `#${String(docs.rank)} (${docs.url})`
          : 'none of the results',
        tools: found
          ? `#${String(found.rank)} of the ${found.search} search (${found.url})`
          : 'none of the results',
      };
      return judged(
        id,
        docs && found ? PASSED : earned ? warning(earned) : FAILED,
        'search.docs_and_tools',
        [],
        { details },
      );
    },
  );

/**
 * Brand name discoverability: where the company's domain first appears in a
 * search for its name. The method's verdicts: within the top 5 passes; lower
 * in the top 10 warns with 1 point, or 2 when the domain appears at least 3
 * times; absent fails.
 */
export const BRAND_TOP_RANK = 5;
export const BRAND_REPEATED_APPEARANCES = 3;
export const brandSearchAccuracy: Check = (input) =>
  needing(
    'brand-search-accuracy',
    input,
    ['brand-search'],
    (answers, subject) => {
      const { asked, results } = answers['brand-search'];
      const positions = results.flatMap((r, index) =>
        onSite(r.url, subject.domain) ? [index + 1] : [],
      );
      const rank = positions[0];
      const base = {
        domain: subject.domain,
        query: asked,
        results: results.length,
      };
      if (rank === undefined)
        return judged(
          'brand-search-accuracy',
          FAILED,
          'brand_search.absent',
          [],
          {
            details: base,
          },
        );
      if (rank <= BRAND_TOP_RANK)
        return judged('brand-search-accuracy', PASSED, 'brand_search.top', [], {
          details: { ...base, rank },
        });
      return positions.length >= BRAND_REPEATED_APPEARANCES
        ? judged(
            'brand-search-accuracy',
            warning(2),
            'brand_search.low_repeated',
            [],
            {
              details: { ...base, rank, count: positions.length },
            },
          )
        : judged('brand-search-accuracy', warning(1), 'brand_search.low', [], {
            details: { ...base, rank },
          });
    },
  );

/**
 * Wikipedia / Wikidata entity presence: an article that links to the
 * company's domain, and an entity whose official website (P856) is on it.
 * Both earn all 4 points; one earns 2; neither fails (published verdicts).
 */
export const wikipediaPresence: Check = (input) =>
  needing(
    'wikipedia-presence',
    input,
    ['wikipedia', 'wikidata'],
    (answers, subject) => {
      const article = answers.wikipedia.pages.find((page) =>
        page.links.some((link) => onSite(link, subject.domain)),
      );
      const item = answers.wikidata.items.find((entity) =>
        onSite(entity.website, subject.domain),
      );
      const search = answers.wikipedia.search;
      if (article && item)
        return judged('wikipedia-presence', PASSED, 'wikipedia.both', [], {
          details: {
            article: article.title,
            item: item.id,
            domain: subject.domain,
          },
        });
      if (item)
        return judged(
          'wikipedia-presence',
          warning(2),
          'wikipedia.wikidata_only',
          [],
          {
            details: {
              item: item.id,
              label: item.label,
              domain: subject.domain,
              search,
            },
          },
        );
      if (article)
        return judged(
          'wikipedia-presence',
          warning(2),
          'wikipedia.wikipedia_only',
          [],
          {
            details: { article: article.title, domain: subject.domain, search },
          },
        );
      return judged('wikipedia-presence', FAILED, 'wikipedia.none', [], {
        details: { domain: subject.domain, search },
      });
    },
  );

/**
 * The owner a registry's server page names: Smithery's
 * `smithery.ai/servers/<owner>/…`, mcp.so's `mcp.so/server/<name>/<owner>`.
 */
const REGISTRY_PAGES: readonly RegExp[] = [
  /^https?:\/\/(?:www\.)?smithery\.ai\/servers?\/([^/?#]+)/i,
  /^https?:\/\/(?:www\.)?mcp\.so\/server\/[^/?#]+\/([^/?#]+)/i,
];

/**
 * A link from one of the site's pages to a registry's page for a server the
 * company owns: the owner in the address is the company's name.
 */
function linkedEntry(
  input: EngineInput,
): { page: Observation; href: string } | null {
  const brand = input.lookups.subject.brand.toLowerCase();
  for (const page of readablePages(input.bundle)) {
    const link = pageFacts(body(page), page.finalUrl).links.find((l) =>
      REGISTRY_PAGES.some(
        (pattern) => pattern.exec(l.href)?.[1]?.toLowerCase() === brand,
      ),
    );
    if (link) return { page, href: link.href };
  }
  return null;
}

/**
 * The domain a registry name's reverse-DNS namespace stands for:
 * `com.stripe/mcp` is `stripe.com`. The registry publishes such a namespace
 * (`com.example.*`) only for whoever proves the domain by DNS or HTTP; a
 * GitHub namespace (`io.github.<account>`) stands for github.io, never the
 * company's.
 */
function namespaceDomain(name: string): string {
  return (name.split('/')[0] ?? '').split('.').reverse().join('.');
}

/**
 * Why a registry server is the company's, or null when nothing ties it. Only
 * an active server counts. The registry proves a server's namespace and
 * nothing else: anyone may name any website or remote address, so those
 * count only beside a domain namespace, never a GitHub one
 * (`io.github.<account>`), whose servers point their website at github.com
 * pages and would pass a scan of github.com.
 */
function registryTie(
  server: ReadinessMcpRegistryAnswer['servers'][number],
  domain: string,
): string | null {
  if (server.status !== 'active') return null;
  if (onSite(namespaceDomain(server.name), domain))
    return `its namespace is ${domain}'s`;
  if (server.name.startsWith('io.github.')) return null;
  if (server.websiteUrl !== null && onSite(server.websiteUrl, domain))
    return `its website on ${domain}`;
  const remote = server.remoteUrls.find((url) => onSite(url, domain));
  return remote === undefined ? null : `served from ${remote}`;
}

type PypiProject = NonNullable<Answers<'pypi'>['pypi']['project']>;

/**
 * A PyPI project the company publishes: an address it names (home page,
 * repository or another project URL) on the company's domain or under its
 * GitHub account. PyPI's JSON keeps no maintainer email, so that tie is not
 * read; a project stored before its addresses were kept has none.
 */
function companyProject(
  project: PypiProject,
  subject: ReadinessLookups['subject'],
): boolean {
  const brand = subject.brand.toLowerCase();
  return (project.urls ?? []).some(
    (url) => onSite(url, subject.domain) || githubAccount(url) === brand,
  );
}

/** "mcp" as a word of a package name: `mailer-mcp`, `mcp_server_x`. */
const MCP_NAME = /(?:^|[-_.@/])mcp(?:$|[-_.])/i;

/** The registry listings tied to the company, in the sources that answered. */
function registryEntries(lookups: ReadinessLookups): string[] {
  const { subject } = lookups;
  const entries: string[] = [];
  const registry = sourceOf(lookups, 'mcp-registry');
  if (registry.status === 'answered')
    for (const server of registry.answer.servers) {
      const tie = registryTie(server, subject.domain);
      if (tie !== null)
        entries.push(`the MCP Registry (${server.name}), ${tie}`);
    }
  // An npm package counts only when its latest version declares a bin, so
  // npx can start it.
  const npm = sourceOf(lookups, 'npm');
  const bins = sourceOf(lookups, 'npm-bin');
  const runnable = new Set(
    bins.status === 'answered'
      ? bins.answer.packages.filter((p) => p.bin.length).map((p) => p.name)
      : [],
  );
  if (npm.status === 'answered')
    for (const pkg of npm.answer.packages)
      if (
        (MCP_NAME.test(pkg.name) || pkg.keywords.includes('mcp')) &&
        companyPackage(pkg, subject) &&
        runnable.has(pkg.name)
      )
        entries.push(`npm (${pkg.name}), published by the company`);
  // A PyPI project counts when "mcp" is a word of its name and its summary
  // says it is an MCP server.
  const pypi = sourceOf(lookups, 'pypi-mcp');
  if (pypi.status === 'answered')
    for (const project of pypi.answer.projects)
      if (
        MCP_NAME.test(project.name) &&
        /\bmcp\b|model context protocol/i.test(project.summary) &&
        /\bserver\b/i.test(project.summary) &&
        companyProject(project, subject)
      )
        entries.push(`PyPI (${project.name}), published by the company`);
  return entries;
}

/**
 * Listed in MCP registries, counting only entries the company owns: an
 * active official MCP Registry server whose namespace is the company's
 * domain, or, under a namespace that is not a GitHub account's, whose
 * website or remote address is on it; an npm package of the company's that
 * runs as an MCP server (a bin in its latest version); a PyPI project of the
 * company's named and summarised as one; or a link from the site's pages to
 * a Smithery or mcp.so server page whose owner is the company. Smithery's
 * own search needs a key a scan does not hold (it answers 500 without one).
 *
 * A miss counts only when the official MCP Registry, npm or PyPI answered;
 * when none did, the method calls it not applicable, since it could not
 * look. Its verdicts also call a miss not applicable on a site where no MCP
 * server was detected.
 */
export const mcpRegistryListed: Check = (input) => {
  const id = 'mcp-registry-listed';
  const entries = registryEntries(input.lookups);
  const linked = linkedEntry(input);
  if (linked)
    entries.push(`${linked.href}, linked from ${linked.page.finalUrl}`);
  if (entries.length)
    return judged(
      id,
      PASSED,
      'mcp_registry.verified',
      linked ? [linked.page] : [],
      {
        details: { entries: entries.join('; ') },
      },
    );
  if (!servers(input.bundle).length)
    return judged(id, NOT_APPLICABLE, 'mcp_registry.no_server', []);
  const answered = (['mcp-registry', 'npm', 'pypi-mcp'] as const).filter(
    (source) => sourceOf(input.lookups, source).status === 'answered',
  );
  if (!answered.length)
    return judged(id, NOT_APPLICABLE, 'mcp_registry.not_looked', []);
  return judged(id, FAILED, 'mcp_registry.none', [], {
    details: {
      searched: answered
        .map((source) => LOOKUP_SOURCE_NAMES[source])
        .join(', '),
    },
  });
};

/**
 * NPM/PyPI SDK package: a package the company publishes on npm, or a PyPI
 * project of the company's name whose addresses tie it to the company.
 * Neither fails.
 */
export const npmSdkPackage: Check = (input) => {
  // Either registry passes it, so one that answered with the company's
  // package decides even when the other could not be searched.
  const npm = sourceOf(input.lookups, 'npm');
  const pypi = sourceOf(input.lookups, 'pypi');
  const subject = input.lookups.subject;
  const pkg =
    npm.status === 'answered'
      ? npm.answer.packages.find((p) => companyPackage(p, subject))
      : undefined;
  if (pkg)
    return judged('npm-sdk-package', PASSED, 'packages.found', [], {
      details: {
        registry: 'npm',
        name: pkg.name,
        description: pkg.description,
      },
    });
  const project = pypi.status === 'answered' ? pypi.answer.project : null;
  if (project && companyProject(project, subject))
    return judged('npm-sdk-package', PASSED, 'packages.found', [], {
      details: {
        registry: 'PyPI',
        name: project.name,
        description: project.summary,
      },
    });
  if (npm.status !== 'answered')
    return unreadLookup('npm-sdk-package', 'npm', npm);
  if (pypi.status !== 'answered')
    return unreadLookup('npm-sdk-package', 'pypi', pypi);
  return judged('npm-sdk-package', FAILED, 'packages.none', [], {
    details: { brand: subject.brand },
  });
};

/**
 * CLI tool available. The scoring model's verdicts: a package of the
 * company's on npm that installs a command passes ("CLI package found on
 * npm: mailer-cli"); so does a Homebrew core formula of the company's name
 * whose home page is on its domain; a CLI the site's llms.txt mentions earns
 * 2 ("CLI tool mentioned in llms.txt"); nothing fails ("No CLI tool found").
 * The method also looks on PyPI, whose JSON does not say which packages
 * install a command, so that is not read.
 */
export const cliTool: Check = (input) =>
  needing('cli-tool', input, ['npm-bin'], (answers, subject) => {
    const pkg = answers['npm-bin'].packages.find((p) => p.bin.length);
    if (pkg)
      return judged('cli-tool', PASSED, 'cli.npm_package', [], {
        details: { name: pkg.name },
      });
    const brew = sourceOf(input.lookups, 'homebrew');
    const formula = brew.status === 'answered' ? brew.answer.formula : null;
    if (formula?.homepage && onSite(formula.homepage, subject.domain))
      return judged('cli-tool', PASSED, 'cli.homebrew_formula', [], {
        details: { name: formula.name },
      });
    // No CLI package: llms.txt is the other place one counts, so an llms.txt
    // the scan could not read leaves the check open.
    const llms = llmsTxtRead(input.bundle);
    if (llms.kind === 'unread')
      return judged(
        'cli-tool',
        COULDNT_CHECK,
        llms.file ? 'collection.unreadable' : 'collection.not_observed',
        llms.file ? [llms.file] : [],
        llms.file ? { details: { cause: llms.cause } } : {},
      );
    if (llms.kind === 'text' && /\bCLI\b/i.test(llms.text))
      return judged('cli-tool', warning(2), 'cli.llms_mention', [llms.file]);
    // Homebrew not asked: it may hold the company's CLI.
    if (brew.status !== 'answered')
      return unreadLookup('cli-tool', 'homebrew', brew);
    return judged('cli-tool', FAILED, 'cli.none', [llms.file]);
  });

/** ChatGPT app listed: the directory offers no interface a scan may search. */
export const chatgptAppListed: Check = (input) =>
  unreadLookup(
    'chatgpt-app-listed',
    'chatgpt-apps',
    sourceOf(input.lookups, 'chatgpt-apps'),
  );

/**
 * Agent platform configs and the Agent Plugins manifest are looked for in
 * the company's GitHub repositories, which GitHub searches only for a
 * signed-in caller: couldn't-check, with that cause. Both are emerging, so
 * neither counts.
 */
export const agentRulesRepo: Check = (input) =>
  unreadLookup('agent-rules-repo', 'github', sourceOf(input.lookups, 'github'));

export const agentPluginsRepo: Check = (input) =>
  unreadLookup(
    'agent-plugins-repo',
    'github',
    sourceOf(input.lookups, 'github'),
  );

/**
 * The company's own skills on skills.sh: those published from its GitHub
 * account, the one named for it. Only self-published skills count
 * (published); the rest are others' skills that mention it. A skill
 * published from the company's own domain (source `mailer.example.com`) is not
 * counted: the reference count for mailer.example.com on 2026-10-11 is 11,
 * the skills of the mailer account alone, without the one from mailer.example.com.
 */
function officialSkills(
  answer: Answers<'skills-sh'>['skills-sh'],
  brand: string,
) {
  const official = answer.skills.filter(
    (s) => s.source.split('/')[0]?.toLowerCase() === brand.toLowerCase(),
  );
  return {
    official,
    installs: official.reduce((sum, s) => sum + s.installs, 0),
    others: answer.skills.length - official.length,
  };
}

export const skillsShListed: Check = (input) =>
  needing('skills-sh-listed', input, ['skills-sh'], (answers, subject) => {
    const { official, installs, others } = officialSkills(
      answers['skills-sh'],
      subject.brand,
    );
    return official.length
      ? judged('skills-sh-listed', PASSED, 'skills_sh.listed', [], {
          details: { count: official.length, installs, owner: subject.brand },
        })
      : judged('skills-sh-listed', FAILED, 'skills_sh.none', [], {
          details: { brand: subject.brand, others },
        });
  });

/** "Goal: 5+" skills, as the method's warning says; fewer earns 1 of 2. */
export const SKILLS_SH_RICH = 5;
export const skillsShQuality: Check = (input) =>
  needing('skills-sh-quality', input, ['skills-sh'], (answers, subject) => {
    const { official, installs, others } = officialSkills(
      answers['skills-sh'],
      subject.brand,
    );
    if (!official.length)
      return judged('skills-sh-quality', FAILED, 'skills_sh.none', [], {
        details: { brand: subject.brand, others },
      });
    return official.length >= SKILLS_SH_RICH
      ? judged('skills-sh-quality', PASSED, 'skills_sh.rich', [], {
          details: { count: official.length, installs },
        })
      : judged('skills-sh-quality', warning(1), 'skills_sh.limited', [], {
          details: { count: official.length, installs },
        });
  });
