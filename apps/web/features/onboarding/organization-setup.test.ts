import { describe, expect, it } from 'vitest';
import { domainOf } from '../../lib/logo-dev';
import { organizationSetup } from './organization-setup';
import { previewCompany, previewWorkspace } from './preview-label';

describe('organization setup', () => {
  it('sends only the website', () => {
    // This fails if a name is put back into the create body: the API's strict
    // body refuses it.
    expect(organizationSetup('  app.ledgerline.example/login  ')).toEqual({
      initialWorkspace: { websiteUrl: 'app.ledgerline.example/login' },
    });
  });

  it('previews the name the API will store', () => {
    // This fails if the preview takes the first label ("App") or drops the
    // private suffixes ("GitHub"), so the screen shows a name that is not stored.
    expect(previewCompany('https://app.example.org/login')).toBe('Example');
    expect(previewWorkspace('meta-models.github.io')).toBe('Meta-models');
    expect(previewCompany('not a website')).toBe('your company');
    expect(previewWorkspace('co.uk')).toBe('Your workspace');
  });

  it('asks for a logo only once the website is a host', () => {
    // This fails if a partial name fetches a logo, a typed domain keeps the
    // globe, or a private host is sent to logo.dev.
    expect(domainOf('')).toBeUndefined();
    expect(domainOf('artisan')).toBeUndefined();
    expect(domainOf('example.com')).toBe('example.com');
    expect(domainOf('https://www.example.com/docs')).toBe('www.example.com');
    expect(domainOf('api.customer.example.internal')).toBeUndefined();
    expect(domainOf('10.1.2.3')).toBeUndefined();
    expect(domainOf('db.corp.local')).toBeUndefined();
  });

  it('refuses a website that is not a public host', () => {
    expect(organizationSetup('not a website')).toBeNull();
    expect(organizationSetup('https://user:pass@acme.test')).toBeNull();
  });
});
