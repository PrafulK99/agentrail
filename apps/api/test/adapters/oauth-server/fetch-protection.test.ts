import { describe, expect, it } from 'vitest';

import {
  FetchProtectionUnavailableError,
  requireFetchProtection,
} from '../../../src/adapters/oauth-server/provider.js';

describe('the sign-in server’s fetch protection', () => {
  // Fails if someone drops the boot check, or lets it pass with no fetch
  // dispatcher: the library would then fetch metadata documents unprotected
  // from private addresses, with only a warning (lld.md §10).
  it('refuses to start without Node’s fetch dispatcher, and starts with it', () => {
    expect(() => requireFetchProtection({})).toThrow(
      FetchProtectionUnavailableError,
    );
    expect(() => requireFetchProtection()).not.toThrow();
  });
});
