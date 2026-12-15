import { onSite } from '@agentrail/contracts/site';
import { z } from 'zod';

import type {
  LookupAnswer,
  LookupSubject,
} from '../../ports/readiness-lookups.js';
import {
  LookupNotSearchableError,
  LookupProviderError,
} from '../../ports/readiness-lookups.js';
import { jsonOf, lookupJson, lookupText, readAnswer } from './request.js';

/**
 * The public registries a scan searches by the company's name; none needs a
 * key. npm's search, PyPI's project by name (it has no search) and skills.sh,
 * each one request, the source's first page as it ranks it; the official MCP
 * Registry, every page of its answer, as it lists by name rather than rank.
 */

export interface RegistriesConfig {
  readonly requestTimeoutMs: number;
  /** Overridden only to replay captured responses; unset in every real use. */
  readonly baseUrls?: {
    readonly npm?: string;
    readonly pypi?: string;
    readonly mcpRegistry?: string;
    readonly skillsSh?: string;
    readonly homebrew?: string;
  };
}

const npmSchema = z.object({
  objects: z.array(
    z.object({
      package: z.object({
        name: z.string(),
        // npm does not check what authors publish: any field they write can
        // be a list (a keyword; `batchflow` 0.4.0's homepage is a list of
        // one), so each is read by `authoredText`, never required to be text.
        description: z.unknown().optional(),
        keywords: z.array(z.unknown()).optional(),
        links: z
          .object({
            homepage: z.unknown().optional(),
            repository: z.unknown().optional(),
          })
          .optional(),
        publisher: z.object({ email: z.string().optional() }).optional(),
        maintainers: z
          .array(z.object({ email: z.string().optional() }))
          .optional(),
      }),
    }),
  ),
});

/**
 * A field a package's author wrote: the text it gives, or the first text in
 * its list; null for anything else, or an empty string, which npm answers
 * for a link a package does not set.
 */
function authoredText(value: unknown): string | null {
  const first = Array.isArray(value)
    ? value.find((one): one is string => typeof one === 'string')
    : value;
  return typeof first === 'string' && first !== '' ? first : null;
}

/** A package's latest version and the commands it installs. */
const npmPackageSchema = z.object({
  'dist-tags': z.object({ latest: z.string() }),
  versions: z.record(
    z.string(),
    z.object({
      bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
    }),
  ),
});

const pypiSchema = z.object({
  info: z.object({
    name: z.string(),
    summary: z.string().nullable(),
    home_page: z.string().nullable().optional(),
    project_urls: z.record(z.string(), z.string()).nullable().optional(),
  }),
});

/** Homebrew's core formula JSON (formulae.brew.sh/api/formula/<name>.json). */
const homebrewSchema = z.object({
  name: z.string(),
  desc: z.string().nullable(),
  homepage: z.string().nullable(),
});

/** A PyPI project as kept: its name, summary and the addresses it names. */
function pypiProject(info: z.infer<typeof pypiSchema>['info']) {
  return {
    name: info.name,
    summary: info.summary ?? '',
    urls: [
      ...new Set(
        [info.home_page, ...Object.values(info.project_urls ?? {})].filter(
          (u): u is string => typeof u === 'string' && u !== '',
        ),
      ),
    ],
  };
}

/**
 * The names an MCP server of the company's is published under on PyPI, as
 * the method tries them after the names the site itself gives.
 */
export function pypiMcpNames(brand: string): string[] {
  return [`${brand}-mcp`, `mcp-server-${brand}`, `${brand}-mcp-server`];
}

/**
 * The registry's server list, `GET /v0/servers`, as it answered on
 * 17 Nov 2026: each entry's `server` as published -- `title`, `websiteUrl`
 * and `remotes` are not always there -- beside the registry's own `_meta`.
 */
const mcpRegistrySchema = z.object({
  metadata: z.object({ nextCursor: z.string().min(1).optional() }),
  servers: z.array(
    z.object({
      server: z.object({
        name: z.string(),
        title: z.string().min(1).optional(),
        websiteUrl: z.string().min(1).optional(),
        remotes: z.array(z.object({ url: z.string().min(1) })).optional(),
      }),
      _meta: z.object({
        'io.modelcontextprotocol.registry/official': z.object({
          status: z.string().min(1),
        }),
      }),
    }),
  ),
});

const skillsShSchema = z.object({
  skills: z.array(
    z.object({
      id: z.string(),
      source: z.string(),
      name: z.string(),
      installs: z.number().int().nonnegative(),
    }),
  ),
});

/**
 * npm's search answers only for a text of 2 to 64 characters (HTTP 400,
 * `ERR_TEXT_LENGTH`, otherwise: measured 13 Dec 2026), so the company at
 * `x.example` cannot be searched on npm.
 */
const NPM_SEARCH_LENGTH = { min: 2, max: 64 } as const;

/**
 * skills.sh's search answers only for a query of 2 characters or more (HTTP
 * 400, "Query must be at least 2 characters": measured 13 Dec 2026).
 */
const SKILLS_SH_SEARCH_MIN_LENGTH = 2;

/** Whether an email address is at the company's domain or under it. */
function emailOnDomain(email: string | undefined, domain: string): boolean {
  if (email === undefined) return false;
  const at = email.lastIndexOf('@');
  return at >= 0 && onSite(email.slice(at + 1), domain);
}

export function createRegistryLookups(config: RegistriesConfig) {
  const base = config.baseUrls ?? {};
  const get = (provider: string, url: URL, answers?: readonly number[]) =>
    lookupJson({
      provider,
      url,
      requestTimeoutMs: config.requestTimeoutMs,
      ...(answers ? { answers } : {}),
    });

  return {
    npm: async (subject: LookupSubject): Promise<LookupAnswer<'npm'>> => {
      if (
        subject.brand.length < NPM_SEARCH_LENGTH.min ||
        subject.brand.length > NPM_SEARCH_LENGTH.max
      )
        throw new LookupNotSearchableError(
          'npm',
          `npm searches only names of ${String(NPM_SEARCH_LENGTH.min)} to ${String(NPM_SEARCH_LENGTH.max)} characters, so "${subject.brand}" cannot be searched there`,
        );
      const url = new URL(
        '-/v1/search',
        base.npm ?? 'https://registry.npmjs.org/',
      );
      url.searchParams.set('text', subject.brand);
      const { objects } = readAnswer('npm', npmSchema, await get('npm', url));
      return {
        search: subject.brand,
        packages: objects.map(({ package: pkg }) => ({
          name: pkg.name,
          description: authoredText(pkg.description) ?? '',
          keywords: (pkg.keywords ?? []).filter(
            (keyword): keyword is string => typeof keyword === 'string',
          ),
          homepage: authoredText(pkg.links?.homepage),
          repository: authoredText(pkg.links?.repository),
          maintainerOnDomain: [pkg.publisher, ...(pkg.maintainers ?? [])].some(
            (person) => emailOnDomain(person?.email, subject.domain),
          ),
        })),
      };
    },

    /**
     * One package's latest version, for the commands it installs: its `bin`
     * names them, or (a bare path) installs one named for the package.
     */
    npmPackage: async (
      name: string,
    ): Promise<LookupAnswer<'npm-bin'>['packages'][number]> => {
      const url = new URL(
        name.replace('/', '%2F'),
        base.npm ?? 'https://registry.npmjs.org/',
      );
      const response = await get('npm', url);
      const answer = readAnswer('npm', npmPackageSchema, response);
      const latest = answer.versions[answer['dist-tags'].latest];
      if (!latest)
        throw new LookupProviderError(
          'npm',
          false,
          "npm's answer names a latest version it does not list",
          response.providerRef,
        );
      const { bin } = latest;
      return {
        name,
        bin:
          bin === undefined
            ? []
            : typeof bin === 'string'
              ? [name.replace(/^@[^/]+\//, '')]
              : Object.keys(bin),
      };
    },

    pypi: async (subject: LookupSubject): Promise<LookupAnswer<'pypi'>> => {
      const url = new URL(
        `pypi/${encodeURIComponent(subject.brand)}/json`,
        base.pypi ?? 'https://pypi.org/',
      );
      // No project of that name is PyPI's answer, not a failure.
      const response = await get('PyPI', url, [404]);
      if (response.status === 404)
        return { name: subject.brand, project: null };
      const { info } = readAnswer('PyPI', pypiSchema, response);
      return { name: subject.brand, project: pypiProject(info) };
    },

    /** Each PyPI project under a name an MCP server is published as. */
    'pypi-mcp': async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'pypi-mcp'>> => {
      const names = pypiMcpNames(subject.brand);
      const projects = [];
      for (const name of names) {
        const url = new URL(
          `pypi/${encodeURIComponent(name)}/json`,
          base.pypi ?? 'https://pypi.org/',
        );
        // eslint-disable-next-line no-await-in-loop -- one name at a time, as the method tries them
        const response = await get('PyPI', url, [404]);
        if (response.status === 404) continue;
        projects.push(
          pypiProject(readAnswer('PyPI', pypiSchema, response).info),
        );
      }
      return { names, projects };
    },

    /** Homebrew's core formula of the company's name. */
    homebrew: async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'homebrew'>> => {
      const url = new URL(
        `api/formula/${encodeURIComponent(subject.brand)}.json`,
        base.homebrew ?? 'https://formulae.brew.sh/',
      );
      // No formula of that name is Homebrew's answer, not a failure; it
      // answers that with a web page, so the text is read as JSON only after.
      const response = await lookupText({
        provider: 'Homebrew',
        url,
        requestTimeoutMs: config.requestTimeoutMs,
        answers: [404],
      });
      if (response.status === 404)
        return { name: subject.brand, formula: null };
      const formula = readAnswer(
        'Homebrew',
        homebrewSchema,
        jsonOf('Homebrew', response),
      );
      return {
        name: subject.brand,
        formula: {
          name: formula.name,
          description: formula.desc ?? '',
          homepage: formula.homepage || null,
        },
      };
    },

    /**
     * The latest version of each server the registry finds for the name.
     * It lists them by name, not by how well they match, 30 a page unless
     * asked for its most, 100 (measured 17 Nov 2026: "vercel" finds 54, and
     * Vercel's own is the 48th), so every page is read, each after the one
     * before names where it ends.
     *
     * It refuses a search shorter than 3 characters (422, "search must
     * contain at least 3 characters": v0.dev, t3.chat and s2.dev on 20 Nov
     * 2026), so a shorter name is searched by the company's reverse-DNS
     * namespace (`chat.t3`), the registry's own tie to a domain.
     */
    'mcp-registry': async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'mcp-registry'>> => {
      const search =
        subject.brand.trim().length >= 3
          ? subject.brand
          : subject.domain.split('.').reverse().join('.');
      const found: z.infer<typeof mcpRegistrySchema>['servers'] = [];
      for (let cursor: string | undefined; ;) {
        const url = new URL(
          'v0/servers',
          base.mcpRegistry ?? 'https://registry.modelcontextprotocol.io/',
        );
        url.searchParams.set('search', search);
        url.searchParams.set('version', 'latest');
        url.searchParams.set('limit', '100');
        if (cursor !== undefined) url.searchParams.set('cursor', cursor);
        const page = readAnswer(
          'the MCP Registry',
          mcpRegistrySchema,
          // eslint-disable-next-line no-await-in-loop -- each page names where the next begins
          await get('the MCP Registry', url),
        );
        found.push(...page.servers);
        cursor = page.metadata.nextCursor;
        if (cursor === undefined) break;
      }
      return {
        search,
        servers: found.map(({ server, _meta: meta }) => ({
          name: server.name,
          title: server.title ?? null,
          websiteUrl: server.websiteUrl ?? null,
          remoteUrls: (server.remotes ?? []).map((remote) => remote.url),
          status: meta['io.modelcontextprotocol.registry/official'].status,
        })),
      };
    },

    'skills-sh': async (
      subject: LookupSubject,
    ): Promise<LookupAnswer<'skills-sh'>> => {
      if (subject.brand.length < SKILLS_SH_SEARCH_MIN_LENGTH)
        throw new LookupNotSearchableError(
          'skills.sh',
          `skills.sh searches only names of ${String(SKILLS_SH_SEARCH_MIN_LENGTH)} characters or more, so "${subject.brand}" cannot be searched there`,
        );
      const url = new URL('api/search', base.skillsSh ?? 'https://skills.sh/');
      url.searchParams.set('q', subject.brand);
      const { skills } = readAnswer(
        'skills.sh',
        skillsShSchema,
        await get('skills.sh', url),
      );
      return {
        search: subject.brand,
        skills: skills.map((s) => ({
          id: s.id,
          source: s.source,
          name: s.name,
          installs: s.installs,
        })),
      };
    },
  };
}
