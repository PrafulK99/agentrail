import { afterEach, describe, expect, it, vi } from 'vitest';

import { tokenMatchesSession } from './token-identity';

const identity = {
  userId: 'user_1',
  sessionId: 'session_1',
  organizationId: undefined,
};
const jwt = (payload: string) => `header.${payload}.signature`;
const encoded = (text: string) => btoa(text).replace(/=+$/, '');

describe('tokenMatchesSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // A token that cannot be decoded is simply not this session's; any other
  // failure is a bug, and treating it as a mismatch would sign the user out.
  it.each([
    {
      kind: 'characters outside base64',
      token: jwt('not*base64'),
      bug: false,
      outcome: 'mismatch',
    },
    {
      kind: 'a payload that is not JSON',
      token: jwt(encoded('not json')),
      bug: false,
      outcome: 'mismatch',
    },
    {
      kind: 'a failure that is not a decode failure',
      token: jwt(encoded('{}')),
      bug: true,
      outcome: 'throws',
    },
  ])('given $kind, $outcome', ({ token, bug, outcome }) => {
    if (bug)
      vi.stubGlobal('atob', () => {
        throw new TypeError('a bug in decoding');
      });
    if (outcome === 'throws')
      expect(() => tokenMatchesSession(token, identity)).toThrow(TypeError);
    else expect(tokenMatchesSession(token, identity)).toBe(false);
  });
});
