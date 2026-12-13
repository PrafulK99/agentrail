import { describe, expect, it } from 'vitest';

import { pagePath, pathMatches } from '../../src/domain/request-path.js';

// Agentrail's analytics has two views on one path: ?view=agent-tools (real
// traffic) and ?view=simulations. Judging's page steps and the workflow
// writer compare pages through these two.
describe('a page’s address', () => {
  // Fails if someone drops the query again (the two views read as one page)
  // or compares it as written (the same page read as two because of its
  // parameter order, encoding, a trailing slash or a fragment).
  it('keeps the query, in one order and encoding, without a trailing slash or fragment', () => {
    expect(
      pagePath(
        new URL(
          'https://app-dev.useagentrail.test/analytics/?view=agent%2Dtools&b=2#top',
        ),
      ),
    ).toBe('/analytics?b=2&view=agent-tools');
    expect(pagePath(new URL('https://app-dev.useagentrail.test/'))).toBe('/');
  });

  // Fails if someone lets a template with a query match another query (the
  // simulations view would reach a real-traffic step), makes a template
  // with no query refuse one (every step stored before queries were kept,
  // and every API request path, would stop matching), refuses a page that
  // adds a parameter (a tracking one), or reads a `{value1}` query value
  // literally.
  it.each([
    ['/analytics?view=agent-tools', '/analytics?view=agent-tools', true],
    ['/analytics?view=agent-tools', '/analytics?view=simulations', false],
    ['/analytics?view=agent-tools', '/analytics', false],
    ['/analytics', '/analytics?view=simulations', true],
    ['/v1/projects/{id}', '/v1/projects/42/', true],
    ['/analytics?view=agent-tools', '/analytics?view=agent-tools&utm=x', true],
    [
      '/analytics?from={value1}&view=agent-tools',
      '/analytics?view=agent-tools&from=2026-11-01',
      true,
    ],
    [
      '/analytics?from={value1}&view=agent-tools',
      '/analytics?view=simulations&from=2026-11-01',
      false,
    ],
  ])('reads %s against %s as %s', (template, path, matches) => {
    expect(pathMatches(template, path)).toBe(matches);
  });
});
