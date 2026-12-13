import { NonRetriableError } from 'inngest';
import { hkdfSync } from 'node:crypto';
import {
  decryptScopedSecret,
  encryptScopedSecret,
} from '../../security/scoped-secret-cipher.js';

/**
 * Tokens are encrypted before they reach the database: AES-256-GCM under
 * `INTEGRATION_TOKEN_KEY`, a fresh nonce each time, and the row's id as
 * additional data, so a token copied into another row does not decrypt.
 * Stored as base64 of nonce, ciphertext and tag.
 */

/** No retry decrypts it again: it extends `NonRetriableError`, as error-handling.md asks. */
export class TokenDecryptError extends NonRetriableError {
  override readonly name = 'TokenDecryptError';

  constructor(
    readonly connectionId: string,
    options: { cause: unknown },
  ) {
    super(
      'Decrypting an integration token failed: the key, the stored bytes or the row do not match',
      options,
    );
  }
}

export function encryptToken(
  plaintext: string,
  key: Buffer,
  connectionId: string,
): string {
  return encryptScopedSecret(plaintext, key, connectionId);
}

export function decryptToken(
  stored: string,
  key: Buffer,
  connectionId: string,
): string {
  try {
    return decryptScopedSecret(stored, key, connectionId);
  } catch (error) {
    // `final()` throws a plain Error when the tag does not verify: the one
    // failure this line can raise for a well-formed key.
    throw new TokenDecryptError(connectionId, { cause: error });
  }
}

/** The connect state's signing key: its own key, never the cipher's bytes. */
export function connectStateKeyFrom(tokenKey: Buffer): Buffer {
  return Buffer.from(
    hkdfSync('sha256', tokenKey, Buffer.alloc(0), 'oauth-state', 32),
  );
}
