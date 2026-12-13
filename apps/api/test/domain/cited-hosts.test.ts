import { describe, expect, it } from 'vitest';

import { hostsNamedIn } from '../../src/domain/cited-hosts.js';

// The sites a final answer's cited line names, for run feedback's credit.
describe('hostsNamedIn', () => {
  it.each([
    // Fails if someone keeps `www.` or the path: research keys competitors
    // by their site.
    {
      rule: 'a link',
      text: 'Go with **AgentCheck** ([docs](https://www.example.com/docs)).',
      hosts: ['example.com'],
    },
    // Fails if someone reads only links with a scheme: agents write bare
    // domains too, on any top-level domain.
    {
      rule: 'a bare domain',
      text: 'AgentCheck (example.com) fits, unlike example.org.',
      hosts: ['example.com', 'example.org'],
    },
    // Fails if someone reads an email address's domain as a cited site.
    {
      rule: 'an email address',
      text: 'Write to sales@example.com for a quote.',
      hosts: [],
    },
  ])('reads $rule', ({ text, hosts }) => {
    expect(hostsNamedIn(text)).toStrictEqual(hosts);
  });
});
