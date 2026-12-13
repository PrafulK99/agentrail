import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentrailBrowserKey } from './agentrail';

/**
 * The key goes into every page of the app. This fails if a source secret
 * (`ajs_`), which sends any event as the source, is accepted for the tag.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Agentrail browser key', () => {
  it('stays off when the key is missing', () => {
    vi.stubEnv('NEXT_PUBLIC_AGENTRAIL_BROWSER_KEY', '');
    expect(agentrailBrowserKey()).toBeUndefined();
  });

  it('refuses a source secret', () => {
    vi.stubEnv('NEXT_PUBLIC_AGENTRAIL_BROWSER_KEY', 'ajs_not_for_the_browser');
    expect(agentrailBrowserKey()).toBeUndefined();
  });

  it('accepts a browser source public key', () => {
    vi.stubEnv('NEXT_PUBLIC_AGENTRAIL_BROWSER_KEY', '  ajp_public_key  ');
    expect(agentrailBrowserKey()).toBe('ajp_public_key');
  });
});
