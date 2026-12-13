import {
  createHash,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  type JsonWebKey,
} from 'node:crypto';

/**
 * Every key Core's own sign-in uses comes from `SESSION_SECRET` through
 * HKDF-SHA256, each under its own label, so one secret serves them all and
 * none of them can stand in for another:
 *
 * - `session`: signs browser-session access tokens (HS256);
 * - `invitation`: signs the token in an invitation's acceptance link;
 * - `oauth-signing`: the P-256 key the MCP sign-in server signs ID tokens
 *   with, unless `MCP_AUTH_SIGNING_JWK` names one;
 * - `oauth-cookies`: the MCP sign-in server's cookie key, unless
 *   `MCP_AUTH_COOKIE_KEYS` names them.
 */
const SALT = 'agentrail-local-auth';

export interface LocalAuthKeys {
  readonly session: Buffer;
  readonly invitation: Buffer;
  readonly oauthSigningJwk: JsonWebKey & { kid: string };
  readonly oauthCookieKeys: readonly [string];
}

function derive(secret: string, label: string, length = 32): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, SALT, label, length));
}

// The P-256 group order: a private scalar must be in [1, n - 1].
const P256_ORDER = BigInt(
  '0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
);

/**
 * A P-256 private key from 32 derived bytes, read the way RFC 5915 writes
 * one (ECPrivateKey with the curve's OID). Node computes the public point.
 * A scalar outside the group, about one in 2^32, takes the next counter.
 */
function p256KeyFrom(secret: string): JsonWebKey & { kid: string } {
  for (let counter = 0; ; counter += 1) {
    const scalar = derive(secret, `oauth-signing:${counter}`);
    const value = BigInt(`0x${scalar.toString('hex')}`);
    if (value === 0n || value >= P256_ORDER) continue;
    const der = Buffer.concat([
      Buffer.from('30310201010420', 'hex'),
      scalar,
      Buffer.from('a00a06082a8648ce3d030107', 'hex'),
    ]);
    const jwk = createPrivateKey({
      key: der,
      format: 'der',
      type: 'sec1',
    }).export({ format: 'jwk' });
    const kid = createHash('sha256')
      .update(`${jwk.x ?? ''}.${jwk.y ?? ''}`)
      .digest('base64url')
      .slice(0, 16);
    return { ...jwk, kid, alg: 'ES256', use: 'sig' };
  }
}

export function deriveLocalAuthKeys(sessionSecret: string): LocalAuthKeys {
  return {
    session: derive(sessionSecret, 'session'),
    invitation: derive(sessionSecret, 'invitation'),
    oauthSigningJwk: p256KeyFrom(sessionSecret),
    oauthCookieKeys: [derive(sessionSecret, 'oauth-cookies').toString('hex')],
  };
}

/** A one-time secret handed to a person: 256 random bits, URL-safe. */
export function randomSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** How a one-time secret is stored: its SHA-256, never the secret itself. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}
