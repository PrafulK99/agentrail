import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  hostLlmsTxtUrls,
  inventory,
  isChangeFile,
  linkKind,
  navLinks,
  siteSeedUrls,
} from '../../../src/modules/brand-vaults/research/discover.js';
import {
  listDocuments,
  understandingDocuments,
  type RoundDocument,
} from '../../../src/modules/brand-vaults/research/research-service.js';

const fixture = (name: string) =>
  readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );

/** A sitemap as round 1 read it, from its captured file. */
const sitemap = (url: string, name: string) => ({
  url,
  finalUrl: url,
  kind: 'sitemap',
  text: fixture(name),
  source: 'public' as const,
});

describe("the llms.txt of the company's other hosts", () => {
  // Fails if someone asks only the site's own llms.txt again: Buildrunner's
  // quickstart is listed only in docs.buildrunner.test/llms.txt (the captured
  // buildrunner-llms.txt), and www.buildrunner.test/llms.txt does not exist
  // (local research, 2026-11-08).
  it('asks each other own host round 1 reached, never another domain', () => {
    expect(
      hostLlmsTxtUrls({
        seedUrls: [
          'https://www.buildrunner.test/',
          'https://www.buildrunner.test/llms.txt',
        ],
        domain: 'buildrunner.test',
        urls: [
          'https://www.buildrunner.test/pricing',
          'https://docs.buildrunner.test/',
          'https://docs.buildrunner.test/mcp',
          'https://status.buildrunner.test/',
          'https://dockyard-dev.test/docs/github-actions/overview',
        ],
      }),
    ).toEqual([
      { url: 'https://docs.buildrunner.test/llms.txt', kind: 'llms_txt' },
      { url: 'https://status.buildrunner.test/llms.txt', kind: 'llms_txt' },
    ]);
  });
});

describe("a company's sitemaps", () => {
  // Parcelbox serves its Swedish sitemap at /sitemap.xml/se (2026-11-08), a
  // path that does not end in .xml. Fails if someone matches a sitemap only
  // by its .xml ending again: the link is then read as a page.
  it('reads a path below a sitemap file as a sitemap', () => {
    expect(linkKind('https://parcelbox-com.test/sitemap.xml/se')).toBe(
      'sitemap',
    );
  });

  // Lumora publishes its CLI and API setup in /SKILL.md. Fails if someone stops
  // seeding or reading SKILL.md as a source document: research misses the CLI
  // and API surfaces it names.
  it('seeds SKILL.md, classifies it as llms_txt, and includes it in profile and index documents', () => {
    const seeds = siteSeedUrls({ websiteUrl: 'https://lumora.test' });
    expect(seeds).toContainEqual({
      url: 'https://lumora.test/SKILL.md',
      kind: 'llms_txt',
    });
    expect(linkKind('https://lumora.test/SKILL.md')).toBe('llms_txt');
    expect(isChangeFile('https://lumora.test/SKILL.md')).toBe(true);

    const skillDoc: RoundDocument = {
      source: 'public',
      url: 'https://lumora.test/SKILL.md',
      finalUrl: 'https://lumora.test/SKILL.md',
      kind: 'llms_txt',
      status: 'read',
      sha256: 'a'.repeat(64),
      captureId: '019a0000-0000-7000-8000-0000000000d9',
    };
    const listed = listDocuments([skillDoc], {
      name: 'Lumora',
      domain: 'lumora.test',
    });
    expect(listed.profile).toEqual([
      { document: skillDoc, label: 'agent_skill_doc' },
    ]);
    expect(listed.index).toEqual([
      { document: skillDoc, label: 'agent_skill_doc' },
    ]);
  });
});

describe('the inventory', () => {
  // Parcelbox's Swedish sitemap (parcelbox-com.test/sitemap.xml/se, 2026-11-08)
  // lists 42 pages; its help pages are under /help, no docs or pricing path.
  // Fails if someone keeps only docs, pricing and sign-up pages in the
  // inventory, as round 1 asks for them: the model never sees the help pages.
  it("lists every page of a company's sitemap, titled from its URL", () => {
    const pages = inventory(
      [
        sitemap(
          'https://parcelbox-com.test/sitemap.xml/se',
          'parcelbox-sitemap-se.xml',
        ),
      ],
      'parcelbox-com.test',
    );

    expect(pages).toHaveLength(42);
    expect(pages).toEqual(
      expect.arrayContaining([
        { url: 'https://parcelbox-com.test/sv-SE', title: 'Sv SE' },
        { url: 'https://parcelbox-com.test/sv-SE/help', title: 'Help' },
        {
          url: 'https://parcelbox-com.test/sv-SE/help/what-is-parcelbox',
          title: 'What is parcelbox',
        },
      ]),
    );
  });
});

describe('the pages the understanding reads', () => {
  // AcmeBot's homepage as captured 2026-11-19: its `<nav>` lists features,
  // pricing and the docs; its footer adds auth, llms.txt, license and source.
  const acmebot = { name: 'AcmeBot', domain: 'acmebot.test' };
  const home = 'https://acmebot.test/';
  const menu = navLinks(
    {
      url: home,
      finalUrl: home,
      kind: 'homepage',
      text: fixture('acmebot-homepage.html'),
      source: 'public',
    },
    acmebot.domain,
  );
  const read = (path: string, sha: string, kind = 'page'): RoundDocument => ({
    source: 'public',
    url: `${home}${path}`,
    finalUrl: `${home}${path}`,
    kind,
    status: 'read',
    sha256: sha.padEnd(64, '0'),
    captureId: '019a0000-0000-7000-8000-0000000000d1',
  });

  it('reads the menu from the nav only', () => {
    // Fails if someone takes the menu from the footer too, as round 1's
    // `pageLinks` does: license and source pages would be read as products.
    expect(menu.map((url) => new URL(url).pathname)).toEqual([
      '/features',
      '/pricing',
      '/docs',
      '/docs/api-reference',
      '/docs/mcp',
      '/docs/getting-started',
    ]);
  });

  it('gives the site reader its pages in order, each once', () => {
    // Fails if someone changes the order (homepage, pricing, docs index,
    // menu pages, each line's own pages) or gives one page twice: pricing
    // is in the menu, and the line's own page is a menu page.
    const { siteReader, lines } = understandingDocuments({
      documents: [
        read('docs', 'docs'),
        read('features', 'features'),
        read('llms.txt', 'llms'),
        read('pricing', 'pricing'),
        read('', 'home', 'homepage'),
        read('docs/mcp', 'mcp'),
      ],
      company: acmebot,
      products: [
        {
          key: 'acmebot',
          name: 'AcmeBot',
          line: null,
          surfaces: [{ kind: 'website', url: `${home}features` }],
        },
      ],
      menu,
      files: [],
    });
    const paths = (pages: typeof siteReader) =>
      pages.map(({ document, label }) => [
        new URL(document.url).pathname,
        label,
      ]);
    expect(paths(siteReader)).toEqual([
      ['/', 'homepage'],
      ['/pricing', 'pricing'],
      ['/llms.txt', 'docs_index'],
      ['/features', 'menu page'],
      ['/docs', 'menu page'],
      ['/docs/mcp', 'menu page'],
    ]);
    expect(lines.map(({ key, pages }) => [key, paths(pages)])).toEqual([
      [
        'acmebot',
        [
          ['/features', 'page of AcmeBot'],
          ['/llms.txt', 'docs_index'],
          ['/', 'homepage'],
        ],
      ],
    ]);
  });
});
