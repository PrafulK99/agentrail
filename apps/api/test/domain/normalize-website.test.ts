import { describe, expect, it } from 'vitest';

import {
  WebsiteNormalizationError,
  companyNameOf,
  normalizeWebsite,
} from '../../src/domain/normalize-website.js';

describe('normalizeWebsite', () => {
  it('defaults a bare host to HTTPS and preserves a meaningful path', () => {
    expect(normalizeWebsite('WWW.Example.com/product?q=1#x')).toEqual({
      websiteUrl: 'https://www.example.com/product',
      normalizedDomain: 'www.example.com',
    });
  });

  it('normalizes IDNA, trailing DNS dots, and scheme-default ports', () => {
    expect(normalizeWebsite('https://BÜCHER.example.:443/docs')).toEqual({
      websiteUrl: 'https://xn--bcher-kva.example/docs',
      normalizedDomain: 'xn--bcher-kva.example',
    });
    expect(normalizeWebsite('http://example.com:80/path').websiteUrl).toBe(
      'http://example.com/path',
    );
  });

  it('preserves non-default ports without putting them in the domain', () => {
    expect(normalizeWebsite('https://example.com:8443/product')).toEqual({
      websiteUrl: 'https://example.com:8443/product',
      normalizedDomain: 'example.com',
    });
  });

  // Fails if someone swaps this route's host rule for the shared module's
  // DNS-name check: `acme.test,` (a stray comma) is accepted as WHATWG URL
  // reads it, as it was before the module; refusing it changes what a
  // customer may enter, which nobody decided (#907 review).
  it('keeps the input WHATWG URL accepts, a stray comma included', () => {
    expect(normalizeWebsite('acme.test,')).toEqual({
      websiteUrl: 'https://acme.test,/',
      normalizedDomain: 'acme.test,',
    });
  });

  it('accepts a 253-character hostname and refuses a longer one', () => {
    const label = 'a'.repeat(63);
    const hostname = (last: number) =>
      `${label}.${label}.${label}.${'b'.repeat(last)}.com`;
    expect(hostname(57)).toHaveLength(253);

    expect(normalizeWebsite(hostname(57)).normalizedDomain).toBe(hostname(57));
    expect(() => normalizeWebsite(hostname(58))).toThrow(
      WebsiteNormalizationError,
    );
  });

  it.each([
    'ftp://example.com',
    'https://user:password@example.com',
    'http://localhost',
    'http://service.localhost',
    'http://service.example.internal',
    'http://127.0.0.1',
    'http://[::1]',
    'single-label',
    '',
  ])('rejects non-public or unsafe input %s', (input) => {
    expect(() => normalizeWebsite(input)).toThrow(WebsiteNormalizationError);
  });
});

describe('companyNameOf', () => {
  it.each([
    ['ledgerline.test', 'Ledgerline'],
    // Subdomains and a two-label public suffix go: not "App".
    ['app.ledgerline.example', 'Ledgerline'],
    // A private suffix is a suffix too: the project label supplies the name.
    ['meta-models.github.io', 'Meta-models'],
  ])('names %s %s', (domain, name) => {
    expect(companyNameOf(domain)).toBe(name);
  });

  it('refuses a host that is only a public suffix', () => {
    expect(() => companyNameOf('co.uk')).toThrow(WebsiteNormalizationError);
    expect(() => companyNameOf('co.uk')).toThrow(
      expect.objectContaining({
        reason: 'no_company_name',
        message: "Enter your company's website.",
      }),
    );
  });
});
