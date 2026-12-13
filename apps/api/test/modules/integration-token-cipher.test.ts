import { describe, expect, it } from 'vitest';

import {
  decryptToken,
  encryptToken,
  TokenDecryptError,
} from '../../src/modules/integrations/token-cipher.js';

// A stored token decrypts only with the API's key and only in its own row.
const key = Buffer.alloc(32, 3);
const acmeRow = '0192f3c4-0000-7000-8000-0000000000a1';
const globexRow = '0192f3c4-0000-7000-8000-0000000000b1';
const token = 'synthetic-slack-cipher-test-token';

describe('integration token cipher', () => {
  it('decrypts what it encrypted, in the same row', () => {
    expect(decryptToken(encryptToken(token, key, acmeRow), key, acmeRow)).toBe(
      token,
    );
  });

  it('refuses a token copied into another row', () => {
    const stored = encryptToken(token, key, acmeRow);
    expect(() => decryptToken(stored, key, globexRow)).toThrow(
      TokenDecryptError,
    );
  });

  it('refuses stored bytes that were changed', () => {
    const bytes = Buffer.from(encryptToken(token, key, acmeRow), 'base64');
    bytes[14] = (bytes[14] ?? 0) ^ 1;
    expect(() => decryptToken(bytes.toString('base64'), key, acmeRow)).toThrow(
      TokenDecryptError,
    );
  });
});
