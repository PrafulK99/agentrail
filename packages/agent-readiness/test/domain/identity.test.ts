import { describe, expect, it } from 'vitest';

import { canonicalResourceIdentity } from '../../src/domain/identity.js';

describe('canonicalResourceIdentity', () => {
  it('canonicalizes transport-equivalent URLs conservatively', () => {
    expect(
      canonicalResourceIdentity({
        url: 'HTTPS://EXAMPLE.COM:443/a/../docs#fragment',
        method: 'GET',
        representation: 'text/html',
      }),
    ).toBe(
      canonicalResourceIdentity({
        url: 'https://example.com/docs',
        method: 'get',
        representation: 'text/html',
      }),
    );
  });

  it('keeps meaningful queries and representation variants distinct', () => {
    const html = canonicalResourceIdentity({
      url: 'https://example.com/docs?version=1',
      method: 'GET',
      representation: 'text/html',
    });

    expect(
      canonicalResourceIdentity({
        url: 'https://example.com/docs?version=2',
        method: 'GET',
        representation: 'text/html',
      }),
    ).not.toBe(html);
    expect(
      canonicalResourceIdentity({
        url: 'https://example.com/docs?version=1',
        method: 'GET',
        representation: 'text/markdown',
      }),
    ).not.toBe(html);
    expect(
      canonicalResourceIdentity({
        url: 'https://example.com/docs?version=1',
        method: 'GET',
        representation: 'text/html; profile="AGENT"',
      }),
    ).not.toBe(
      canonicalResourceIdentity({
        url: 'https://example.com/docs?version=1',
        method: 'GET',
        representation: 'text/html; profile="agent"',
      }),
    );
  });
});
