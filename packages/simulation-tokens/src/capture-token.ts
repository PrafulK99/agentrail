import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The capture token: what a Brand Vault capture's sandbox presents on the
 * capture request's own routes (`/internal/brand-captures/<id>/…`: each
 * document, then the report).
 *
 * It is the attempt token's shape and code path (attempt-token.ts), for a
 * capture request instead of an attempt. The API mints one when it starts
 * the capture's sandbox and is the only party that verifies it. The sandbox
 * never holds it: the sandbox's network puts it on the capture's routes, so
 * nothing inside the machine can read it.
 *
 * **It carries the request's scope**, signed in with it and answered on
 * success, so a route reads the request's row filtered by its organization
 * and workspace.
 *
 * **Its own prefix, signed with the body**: a capture token opens only its
 * own request's routes, and an attempt token relabelled with this prefix
 * does not verify, though both may be signed with one secret.
 *
 * **What it gives up.** It stays valid until its expiry (the sandbox's time
 * limit and the API's margin), however early its request ended; a late call
 * is refused by the request's row, not the token.
 */
const PREFIX = 'argus-capture-';

/** Bumped when the payload's meaning changes. An unknown version is refused. */
const VERSION = 1;

interface TokenPayload {
  readonly v: number;
  /** The capture request. */
  readonly c: string;
  /** The request's organization. */
  readonly o: string;
  /** The request's workspace. */
  readonly w: string;
  /** Expiry, whole seconds since the epoch. */
  readonly x: number;
}

export type CaptureTokenRejection =
  'malformed' | 'version' | 'signature' | 'request' | 'expired';

export type CaptureTokenVerification =
  | {
      readonly kind: 'valid';
      readonly captureRequestId: string;
      readonly orgId: string;
      readonly workspaceId: string;
    }
  | { readonly kind: 'invalid'; readonly reason: CaptureTokenRejection };

function sign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(PREFIX).update(body).digest();
}

/** A token for one capture request in its workspace, valid until `expiresAt`. */
export function mintCaptureToken(input: {
  readonly secret: string;
  readonly captureRequestId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly expiresAt: Date;
}): string {
  const payload: TokenPayload = {
    v: VERSION,
    c: input.captureRequestId,
    o: input.orgId,
    w: input.workspaceId,
    x: Math.floor(input.expiresAt.getTime() / 1000),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  return `${PREFIX}${body}.${sign(input.secret, body).toString('base64url')}`;
}

/**
 * Whether `token` was minted by this secret for `captureRequestId` and has
 * not expired. The request is the caller's -- the one the path names -- so a
 * token for one capture request never opens another's routes. A valid token
 * answers the scope it was minted for.
 */
export function verifyCaptureToken(input: {
  readonly secret: string;
  readonly token: string;
  readonly captureRequestId: string;
  readonly now: Date;
}): CaptureTokenVerification {
  if (!input.token.startsWith(PREFIX))
    return { kind: 'invalid', reason: 'malformed' };
  const [body, signature, ...rest] = input.token
    .slice(PREFIX.length)
    .split('.');
  // Anything after a second dot would give one token many spellings.
  if (body === undefined || signature === undefined || rest.length > 0)
    return { kind: 'invalid', reason: 'malformed' };

  const expected = sign(input.secret, body);
  const presented = Buffer.from(signature, 'base64url');
  // Node decodes base64url leniently; only the spelling we mint encodes back
  // to itself (see run-token.ts).
  if (presented.toString('base64url') !== signature)
    return { kind: 'invalid', reason: 'malformed' };
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  )
    return { kind: 'invalid', reason: 'signature' };

  // Past the signature the payload is ours, built from a typed literal.
  const claims = JSON.parse(
    Buffer.from(body, 'base64url').toString('utf8'),
  ) as TokenPayload;
  if (claims.v !== VERSION) return { kind: 'invalid', reason: 'version' };
  if (claims.c !== input.captureRequestId)
    return { kind: 'invalid', reason: 'request' };
  if (claims.x * 1000 <= input.now.getTime())
    return { kind: 'invalid', reason: 'expired' };
  return {
    kind: 'valid',
    captureRequestId: claims.c,
    orgId: claims.o,
    workspaceId: claims.w,
  };
}
