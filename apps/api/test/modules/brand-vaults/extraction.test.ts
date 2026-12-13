import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { checkExcerpt } from '../../../src/modules/brand-vaults/research/extraction.js';

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

/**
 * One page of a fixture that holds several, each in the `<document>` wrapper
 * its question was given; the excerpt check reads one page's text alone.
 */
function page(name: string, source: string): string {
  const at = source.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const held = new RegExp(
    `<document source="${at}"[^>]*>\\n([\\s\\S]*?)\\n</document>|<source>${at}</source>\\n<document_contents>\\n([\\s\\S]*?)\\n</document_contents>`,
  ).exec(fixture(name));
  const text = held?.[1] ?? held?.[2];
  if (text === undefined) throw new Error(`${source} is not in ${name}`);
  return text;
}

describe('checkExcerpt', () => {
  // Pages as the questions read them, captured from the companies' own
  // sites: Buildrunner's homepage and docs quickstart (HTML turned into
  // Markdown) and Mailer's llms.txt (Markdown as served).
  const buildrunnerHome = page(
    'buildrunner-profile-documents.txt',
    'https://www.buildrunner.test/',
  );
  const buildrunnerDocs = page(
    'buildrunner-docs-pages.txt',
    'https://docs.buildrunner.test/introduction/quickstart',
  );
  const mailerLlms = fixture('mailer-llms.txt');

  it.each([
    // Homepage line `[Documentation How to use Buildrunner](https://docs.buildrunner.test/) [Blog …](…)`.
    [
      'two links’ words in a row',
      buildrunnerHome,
      'How to use Buildrunner Blog Engineering, product, and news',
    ],
    // Docs table row `| \`ubuntu-latest\` | \`buildrunner-2vcpu-ubuntu-2404\` |`.
    [
      'a table row without its bars',
      buildrunnerDocs,
      'ubuntu-latest buildrunner-2vcpu-ubuntu-2404',
    ],
    // `… use the [CLI](https://github.com/mailer/mailer-cli), or connect to the [MCP server](https://mcp.mailer.test/mcp).`
    [
      'a sentence holding links, read as its words',
      mailerLlms,
      'use an official SDK, use the CLI, or connect to the MCP server.',
    ],
    // Fails if someone drops the raw-line check: the plain text has no link
    // addresses, and a step's URL is quoted alone.
    [
      'a link’s address quoted alone',
      buildrunnerHome,
      'https://docs.buildrunner.test/',
    ],
  ])('finds %s', (_, page, quote) => {
    expect(checkExcerpt(page, quote)).toEqual({ text: quote, located: true });
  });

  // Fails if the excerpt matcher compares visible text against raw HTML tags.
  it('finds visible wording inside mixed Markdown and HTML', () => {
    const page =
      '# Queue delays\n\nJobs <em>wait &amp; retry</em> indefinitely.';
    const quote = 'Jobs wait & retry indefinitely.';
    expect(checkExcerpt(page, quote).located).toBe(true);
  });

  it('does not find a sentence the page does not hold', () => {
    expect(
      checkExcerpt(
        buildrunnerHome,
        'We run your GitHub Actions on ARM servers.',
      ).located,
    ).toBe(false);
  });
});
