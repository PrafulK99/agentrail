import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { keptCheck } from '../../../src/modules/brand-vaults/research/documented-steps.js';

/**
 * The pages are Buildrunner's quickstart and dependency-caching pages, in the
 * shape a page scrape returns, and Pagegrab's quickstart (synthetic). The
 * checks are ones a model wrote for those pages: on Buildrunner, whose pages
 * state no check, every one is a blurb, a marketing sentence or a promise.
 */
function page(name: string): string {
  return readFileSync(
    new URL(`../../fixtures/brand-vaults/${name}`, import.meta.url),
    'utf8',
  );
}

describe('keptCheck', () => {
  const buildrunner = page('buildrunner-docs-pages.txt');
  const pagegrab = page('pagegrab-quickstart.txt');

  it.each([
    [
      'a marketing sentence',
      'all official GitHub and popular third-party cache actions transparently interact with our 4x faster, colocated cache, instead of GitHub’s backend.',
      'transparently interact with our 4x faster, colocated cache',
    ],
    [
      'a marketing sentence',
      'rebuilding only what’s changed and speeding up your builds by up to 40x.',
      'speeding up your builds by up to 40x',
    ],
    [
      'a page blurb',
      'Search, filter, and debug past CI runs',
      'Search, filter, and debug past CI runs',
    ],
    ['a promise', 'we’ll disable it for you.', 'disable it for you'],
  ])('refuses %s as a check', (_kind, text, expected) => {
    expect(keptCheck(buildrunner, { text, expected })).toBeUndefined();
  });

  it('keeps the output the docs show in code formatting', () => {
    const check = {
      text: 'The SDK examples print the page’s Markdown, which starts with `# Example Domain`.',
      expected: '# Example Domain',
    };
    expect(keptCheck(pagegrab, check)).toEqual(check);
  });

  it('refuses a check whose sentence is not on the page', () => {
    expect(
      keptCheck(pagegrab, {
        text: 'The response starts with # Example Domain.',
        expected: '# Example Domain',
      }),
    ).toBeUndefined();
  });
});
