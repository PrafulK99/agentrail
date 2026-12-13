import { describe, expect, it } from 'vitest';

import {
  domainWithoutSuffix,
  registrableDomain,
} from '../src/registrable-domain.js';
import {
  hostOf,
  onSite,
  sameSiteHost,
  siteKey,
  withoutQuery,
} from '../src/site.js';

// One row per way two spellings of one site differ. Each row fails if
// someone drops the step it names from the module (watched failing).
describe('site', () => {
  it.each([
    // Fails if someone keeps the scheme in the key: Agentrail's MCP server
    // stood in its vault under both spellings (prod).
    {
      rule: 'scheme',
      address: 'https://mcp.agentrail.co/mcp',
      host: 'mcp.agentrail.co',
      key: 'mcp.agentrail.co/mcp',
    },
    // Fails if someone stops taking `www.` off the site.
    {
      rule: 'www.',
      address: 'https://www.stripe.com/docs',
      host: 'www.stripe.com',
      key: 'stripe.com/docs',
    },
    // Fails if someone keeps a trailing slash in the key.
    {
      rule: 'trailing slash',
      address: 'mailer.test/emails/',
      host: 'mailer.test',
      key: 'mailer.test/emails',
    },
    // Fails if someone keeps the port in the host.
    {
      rule: 'port',
      address: 'api.example.com:8443/v1',
      host: 'api.example.com',
      key: 'api.example.com/v1',
    },
    // Fails if someone stops lower-casing the host; the path keeps its case.
    {
      rule: 'upper case',
      address: 'HTTPS://www.mailer.test/Docs',
      host: 'www.mailer.test',
      key: 'mailer.test/Docs',
    },
    // Fails if someone reads a user name as the host.
    {
      rule: 'credentials',
      address: 'https://user:secret@app.mailer.test/login',
      host: 'app.mailer.test',
      key: 'app.mailer.test/login',
    },
    // Fails if someone keeps a DNS root dot.
    {
      rule: 'trailing dot',
      address: 'https://example.com./dashboard',
      host: 'example.com',
      key: 'example.com/dashboard',
    },
    // Fails if someone drops the path: `/mcp/readonly` is a second server.
    {
      rule: 'path kept',
      address: 'mcp.agentrail.co/mcp/readonly?x=1#y',
      host: 'mcp.agentrail.co',
      key: 'mcp.agentrail.co/mcp/readonly',
    },
    // Fails if someone leaves a Unicode name in Unicode: every stored host
    // and `new URL` write it in ASCII, so the two never matched.
    {
      rule: 'unicode',
      address: 'https://münchen.test/x',
      host: 'xn--mnchen-3ya.test',
      key: 'xn--mnchen-3ya.test/x',
    },
    // Fails if someone reads a package's key as a host.
    {
      rule: 'no host',
      address: 'npm:@acme/cli',
      host: null,
      key: null,
    },
  ])('$rule', ({ address, host, key }) => {
    expect({ host: hostOf(address), key: siteKey(address) }).toEqual({
      host,
      key,
    });
  });

  it.each([
    // Fails if someone ignores `privateSuffixes: true`: a site on a hosting
    // platform's shared domain would be researched as the platform
    // (vercel.app), not as the site's owner.
    {
      address: 'https://meta-models.github.io/',
      privateSuffixes: true,
      domain: 'meta-models.github.io',
      name: 'meta-models',
    },
    {
      address: 'ajv.js.org',
      privateSuffixes: true,
      domain: 'ajv.js.org',
      name: 'ajv',
    },
    // Fails if someone stops taking sub-domains off.
    {
      address: 'https://docs.mailer.test/api',
      privateSuffixes: true,
      domain: 'mailer.test',
      name: 'mailer',
    },
    // Fails if someone ignores `privateSuffixes: false`: who owns the host
    // is Dbcloud, not the project.
    {
      address: 'fonts.googleapis.com',
      privateSuffixes: false,
      domain: 'googleapis.com',
      name: 'googleapis',
    },
    // Fails if someone stops reading the public suffix list.
    {
      address: 'https://co.uk/start',
      privateSuffixes: false,
      domain: null,
      name: null,
    },
    // Fails if someone gives an IP address a registrable domain.
    {
      address: 'http://10.0.0.7:3000/',
      privateSuffixes: true,
      domain: null,
      name: null,
    },
  ])(
    'registrable domain of $address, private suffixes $privateSuffixes',
    ({ address, privateSuffixes, domain, name }) => {
      expect({
        domain: registrableDomain(address, { privateSuffixes }),
        name: domainWithoutSuffix(address, { privateSuffixes }),
      }).toEqual({ domain, name });
    },
  );

  // Fails if someone lets two addresses naming no host be one site, or
  // reads a host that only ends in the domain's letters as on it.
  it.each([
    {
      compare: sameSiteHost,
      a: 'https://www.stripe.com/',
      b: 'stripe.com/docs',
      expected: true,
    },
    {
      compare: sameSiteHost,
      a: 'npm:@acme/cli',
      b: 'npm:@acme/cli',
      expected: false,
    },
    {
      compare: onSite,
      a: 'https://app.ci-runner.example.com/runs',
      b: 'ci-runner.example.com',
      expected: true,
    },
    {
      compare: onSite,
      a: 'https://myci-runner.example.com/',
      b: 'ci-runner.example.com',
      expected: false,
    },
    // Fails if someone compares against the domain as given: a company whose
    // site is www.ci-runner.example.com owns docs.ci-runner.example.com.
    {
      compare: onSite,
      a: 'https://docs.ci-runner.example.com/',
      b: 'https://www.ci-runner.example.com/',
      expected: true,
    },
  ])('$compare.name($a, $b) is $expected', ({ compare, a, b, expected }) => {
    expect(compare(a, b)).toBe(expected);
  });
});

describe('an address without its query', () => {
  // Fails if someone keeps a query or a fragment, which can hold a token
  // minted during a run, or rewrites an address that has neither (a label
  // would gain a trailing slash).
  it.each([
    ['https://example.com/verify?token=abc', 'https://example.com/verify'],
    [
      'https://example.com/docs/mcp.md?h=9Q#top',
      'https://example.com/docs/mcp.md',
    ],
    ['https://example.com', 'https://example.com'],
    ['example.com/verify?token=abc', 'example.com/verify'],
  ])('%s is %s', (address, shown) => {
    expect(withoutQuery(address)).toBe(shown);
  });
});
