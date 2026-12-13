import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export function encryptScopedSecret(
  plaintext: string,
  key: Buffer,
  scope: string,
): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(scope, 'utf8'));
  const body = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64');
}

export function decryptScopedSecret(
  stored: string,
  key: Buffer,
  scope: string,
): string {
  const bytes = Buffer.from(stored, 'base64');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    bytes.subarray(0, NONCE_BYTES),
  );
  decipher.setAAD(Buffer.from(scope, 'utf8'));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES)),
    decipher.final(),
  ]).toString('utf8');
}

function isGcmAuthFailure(err: unknown): err is Error {
  if (!(err instanceof Error)) return false;
  const code = 'code' in err ? err.code : undefined;
  return (
    err.message === 'Unsupported state or unable to authenticate data' ||
    code === 'ERR_OSSL_BAD_DECRYPT' ||
    err.message.includes('bad decrypt')
  );
}

/** Which key opened a secret stored before or after a key rotation. */
export type RotatingDecryption =
  | { readonly key: 'current'; readonly plaintext: string }
  | { readonly key: 'previous'; readonly plaintext: string }
  /** Neither key authenticates the stored value. */
  | { readonly key: 'neither'; readonly cause: Error };

/**
 * Decrypts with `key`, then with `previousKey` where an AES-GCM
 * authentication failure says the value was written under the key a
 * rotation replaced. Says which key opened it, so the caller can store it
 * again under `key`. Any failure other than authentication is thrown.
 */
export function decryptScopedSecretWithRotation(
  stored: string,
  key: Buffer,
  previousKey: Buffer | undefined,
  scope: string,
): RotatingDecryption {
  try {
    return {
      key: 'current',
      plaintext: decryptScopedSecret(stored, key, scope),
    };
  } catch (err) {
    if (!isGcmAuthFailure(err)) throw err;
    if (previousKey === undefined) return { key: 'neither', cause: err };
    try {
      return {
        key: 'previous',
        plaintext: decryptScopedSecret(stored, previousKey, scope),
      };
    } catch (previousErr) {
      if (!isGcmAuthFailure(previousErr)) throw previousErr;
      return { key: 'neither', cause: previousErr };
    }
  }
}
