import { z } from 'zod';

/**
 * What outside sources said about the company, asked before scoring and kept
 * beside the scan's evidence (`lookups.json`), so scoring the same scan again
 * reads the same answers and never asks again.
 *
 * Each source is `answered`, with its own answer, or `failed`, with its cause:
 * a sentence of ours for the check to show (an interface the source does not
 * offer, a lookup not available right now); what the source said is logged
 * and reported. Every check that needs a failed source is couldn't-check,
 * with that cause.
 *
 * Answers keep only what the checks read, in the order the source gave it.
 */
export const READINESS_LOOKUP_SOURCES = [
  /** Parallel web search for the company's name alone. */
  'brand-search',
  /** Parallel web search for the company's API docs. */
  'developer-search',
  /**
   * Parallel web search for the company's MCP server, SDK or CLI. Added
   * after lookups were first stored: absent from older ones.
   */
  'tools-search',
  'wikipedia',
  'wikidata',
  'npm',
  /** Each npm package the company publishes, read for the commands it installs. */
  'npm-bin',
  'pypi',
  /**
   * PyPI projects under the names an MCP server of the company's is
   * published as (`<brand>-mcp`, `mcp-server-<brand>`, `<brand>-mcp-server`).
   * Absent from lookups stored before it was asked.
   */
  'pypi-mcp',
  /** Homebrew's core formula of the company's name. Absent from older lookups. */
  'homebrew',
  'go',
  /** The official MCP Registry (registry.modelcontextprotocol.io). */
  'mcp-registry',
  'mcp-so',
  'skills-sh',
  'chatgpt-apps',
  'github',
  /** AgentID's directory of the apps that accept Sign in with AgentID. */
  'agentid-directory',
] as const;

export const readinessLookupSourceSchema = z.enum(READINESS_LOOKUP_SOURCES);

const text = z.string();
const url = z.string().min(1);

/**
 * A source with no answer, and why, in our own words: `failed` when it was
 * asked and could not be read (the failure is logged and reported), or
 * `not_asked` when the scan was scored without its lookups (one run on the
 * scanning machine, which looks nothing up). A check that needs a failed
 * source counts at none of its points; one that needs a source never asked
 * is left out of the score.
 */
const unreadSchema = z
  .object({
    status: z.enum(['failed', 'not_asked']),
    /** Our sentence for the check to show. */
    cause: z.string().min(1),
  })
  .strict();

const answered = <T extends z.ZodType>(answer: T) =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('answered'), answer }).strict(),
    unreadSchema,
  ]);

/** A web search's results, in the order the search ranked them. */
const searchAnswerSchema = z
  .object({
    /** The query or objective the search was given. */
    asked: text,
    results: z.array(z.object({ url, title: text }).strict()).readonly(),
  })
  .strict();

const wikipediaAnswerSchema = z
  .object({
    search: text,
    /**
     * The articles the search found, in its order, each with its external
     * links to the company's domain or a subdomain (none for most).
     */
    pages: z
      .array(
        z
          .object({
            title: text,
            links: z.array(url).readonly(),
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

const wikidataAnswerSchema = z
  .object({
    search: text,
    /** The entities the search found that state an official website (P856). */
    items: z
      .array(z.object({ id: text, label: text, website: url }).strict())
      .readonly(),
  })
  .strict();

const npmAnswerSchema = z
  .object({
    search: text,
    packages: z
      .array(
        z
          .object({
            name: text,
            description: text,
            keywords: z.array(text).readonly(),
            homepage: url.nullable(),
            repository: url.nullable(),
            /**
             * Whether the publisher's or a maintainer's email address is on
             * the company's domain. Only this is kept: the addresses are
             * people's.
             */
            maintainerOnDomain: z.boolean(),
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

const npmBinAnswerSchema = z
  .object({
    /**
     * The company's npm packages (the ownership rule over npm's search), in
     * search order, each with the commands its latest version installs
     * (`bin`); none for a library.
     */
    packages: z
      .array(z.object({ name: text, bin: z.array(text).readonly() }).strict())
      .readonly(),
  })
  .strict();

/**
 * A PyPI project: its name, summary, and the addresses it names -- its home
 * page and project URLs -- which tie it to a company. The addresses are
 * absent from lookups stored before they were kept.
 */
const pypiProjectSchema = z
  .object({
    name: text,
    summary: text,
    urls: z.array(url).readonly().optional(),
  })
  .strict();

const pypiAnswerSchema = z
  .object({
    /** The project name asked for. */
    name: text,
    /** The project of that name, or null when PyPI has none. */
    project: pypiProjectSchema.nullable(),
  })
  .strict();

const pypiMcpAnswerSchema = z
  .object({
    /** The names asked for, in order. */
    names: z.array(text).readonly(),
    /** The projects PyPI has under them, in that order. */
    projects: z.array(pypiProjectSchema).readonly(),
  })
  .strict();

const homebrewAnswerSchema = z
  .object({
    /** The formula name asked for. */
    name: text,
    /** The core formula of that name, or null when Homebrew has none. */
    formula: z
      .object({ name: text, description: text, homepage: url.nullable() })
      .strict()
      .nullable(),
  })
  .strict();

/**
 * The official MCP Registry's servers for the company's name, the latest
 * version of each, in its order.
 */
const mcpRegistryAnswerSchema = z
  .object({
    search: text,
    servers: z
      .array(
        z
          .object({
            /**
             * The server's name, `<reverse-DNS namespace>/<name>`
             * (`com.stripe/mcp`): the registry publishes a domain's namespace
             * only for whoever proves they hold the domain.
             */
            name: text,
            title: text.nullable(),
            websiteUrl: url.nullable(),
            /** Where it is reached as a remote server; none for a local one. */
            remoteUrls: z.array(url).readonly(),
            /**
             * The registry's own status for the version: `active`, or
             * `deprecated` or `deleted` once its publisher retires it.
             */
            status: text,
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

const skillsShAnswerSchema = z
  .object({
    search: text,
    skills: z
      .array(
        z
          .object({
            id: text,
            /** Where the skill is published from: `owner/repo`, or a domain. */
            source: text,
            name: text,
            installs: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .readonly(),
  })
  .strict();

/**
 * The apps AgentID's directory lists whose website is on the company's
 * domain or under it, in its order: each one's name, its website, and
 * whether the directory marks it coming soon (listed before it accepts
 * AgentID). None when the company is not listed.
 */
const agentidDirectoryAnswerSchema = z
  .object({
    apps: z
      .array(
        z
          .object({ name: text, website: url, comingSoon: z.boolean() })
          .strict(),
      )
      .readonly(),
  })
  .strict();

/**
 * The company's main product term for the brand search ("mailer Email API"),
 * written by a model from the homepage's title and text. `none` (the page
 * names no product) searches the name alone, as does `unanswered`, with why.
 */
const productTermSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('written'),
      term: z.string().min(1),
      /** The model that answered, as configured (`anthropic:claude-haiku-5-5`). */
      model: z.string().min(1),
      /** The prompt asked, `<id>@<version>`. */
      question: z.string().min(1),
    })
    .strict(),
  z
    .object({
      status: z.literal('none'),
      model: z.string().min(1),
      question: z.string().min(1),
    })
    .strict(),
  z
    .object({ status: z.literal('unanswered'), cause: z.string().min(1) })
    .strict(),
]);

export const readinessLookupsSchema = z
  .object({
    version: z.literal(1),
    /** Who was looked up: the company's domain and its name. */
    subject: z
      .object({
        /**
         * The website's registrable domain (`stripe.com` for a scan of
         * `docs.stripe.com`); results on it or under it count.
         */
        domain: z.string().min(1),
        /** The registrable domain's name, `example` for `example.com`. */
        brand: z.string().min(1),
      })
      .strict(),
    productTerm: productTermSchema,
    sources: z
      .object({
        'brand-search': answered(searchAnswerSchema),
        'developer-search': answered(searchAnswerSchema),
        'tools-search': answered(searchAnswerSchema).optional(),
        wikipedia: answered(wikipediaAnswerSchema),
        wikidata: answered(wikidataAnswerSchema),
        npm: answered(npmAnswerSchema),
        'npm-bin': answered(npmBinAnswerSchema),
        pypi: answered(pypiAnswerSchema),
        'pypi-mcp': answered(pypiMcpAnswerSchema).optional(),
        homebrew: answered(homebrewAnswerSchema).optional(),
        // Go, mcp.so and the ChatGPT app directory offer no interface a scan
        // may search (2026-10-11), and GitHub searches code only for a
        // signed-in caller, which a scan is not: always failed, naming that.
        go: unreadSchema,
        'mcp-registry': answered(mcpRegistryAnswerSchema),
        'mcp-so': unreadSchema,
        'skills-sh': answered(skillsShAnswerSchema),
        'chatgpt-apps': unreadSchema,
        github: unreadSchema,
        'agentid-directory': answered(agentidDirectoryAnswerSchema),
      })
      .strict(),
  })
  .strict()
  .meta({ id: 'AgentReadinessLookups' });

export type ReadinessLookupSource = z.infer<typeof readinessLookupSourceSchema>;
export type ReadinessLookups = z.infer<typeof readinessLookupsSchema>;
export type ReadinessLookupSources = ReadinessLookups['sources'];
/** A source's stored answer: answered with its own shape, failed, or not asked. */
export type ReadinessLookupAnswer<S extends ReadinessLookupSource> =
  ReadinessLookupSources[S];
export type ReadinessProductTerm = z.infer<typeof productTermSchema>;
export type ReadinessSearchAnswer = z.infer<typeof searchAnswerSchema>;
export type ReadinessWikipediaAnswer = z.infer<typeof wikipediaAnswerSchema>;
export type ReadinessWikidataAnswer = z.infer<typeof wikidataAnswerSchema>;
export type ReadinessNpmAnswer = z.infer<typeof npmAnswerSchema>;
export type ReadinessNpmBinAnswer = z.infer<typeof npmBinAnswerSchema>;
export type ReadinessPypiAnswer = z.infer<typeof pypiAnswerSchema>;
export type ReadinessPypiProject = z.infer<typeof pypiProjectSchema>;
export type ReadinessPypiMcpAnswer = z.infer<typeof pypiMcpAnswerSchema>;
export type ReadinessHomebrewAnswer = z.infer<typeof homebrewAnswerSchema>;
export type ReadinessMcpRegistryAnswer = z.infer<
  typeof mcpRegistryAnswerSchema
>;
export type ReadinessSkillsShAnswer = z.infer<typeof skillsShAnswerSchema>;
export type ReadinessAgentidDirectoryAnswer = z.infer<
  typeof agentidDirectoryAnswerSchema
>;
