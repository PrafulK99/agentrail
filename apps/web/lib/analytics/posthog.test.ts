import { afterEach, describe, expect, it, vi } from 'vitest';
import { posthogProjectKey } from './posthog';

/**
 * The product app and the marketing site share one PostHog project. This fails
 * if a personal key is accepted in the browser.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('PostHog project token', () => {
  it('stays off when the token is missing', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '');
    expect(posthogProjectKey()).toBeUndefined();
  });

  it('refuses a personal key', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phx_not_for_the_browser');
    expect(posthogProjectKey()).toBeUndefined();
  });

  it('accepts the public project token', () => {
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', '  phc_public_token  ');
    expect(posthogProjectKey()).toBe('phc_public_token');
  });
});
