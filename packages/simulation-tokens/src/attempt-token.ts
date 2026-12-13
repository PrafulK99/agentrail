import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The attempt token: what a brand discovery attempt's sandbox presents on the
 * attempt's own routes (`/internal/brand-attempts/<id>/…`: the record's files,
 * the report, the tools' calls).
 *
 * It is the journey token's shape and code path (journey-token.ts). The API
 * mints one when it starts the attempt's sandbox and is the only party that
 * verifies it. The sandbox never holds it: the sandbox's network puts it on
 * the attempt's routes, so nothing inside the machine can read it. Checking
 * one is arithmetic: the signature, the attempt it names, the clock.
 *
 * **It carries the attempt's scope.** The organization and workspace the
 * attempt belongs to are signed in with it and answered on success, so a
 * route reads the attempt's row filtered by all three, as every
 * tenant-scoped read must.
 *
 * **Its own prefix, signed with the body**, as every format here is: an
 * attempt token opens only its own attempt's routes, and no other format
 * relabelled with this prefix verifies.
 *
 * **What it gives up.** It stays valid until its expiry (the sandbox's time
 * limit and the API's margin, chosen by whoever mints it), however early its
 * attempt ended; a late call is refused by the attempt's row, not the token.
 */
const PREFIX = 'argus-attempt-';

/** Bumped when the payload's meaning changes. An unknown version is refused. */
const VERSION = 1;

interface TokenPayload {
  readonly v: number;
  /** The attempt. */
  readonly a: string;
  /** The attempt's organization. */
  readonly o: string;
  /** The attempt's workspace. */
  readonly w: string;
  /** Expiry, whole seconds since the epoch. */
  readonly x: number;
}

export type AttemptTokenRejection =
  'malformed' | 'version' | 'signature' | 'attempt' | 'expired';

export type AttemptTokenVerification =
  | {
      readonly kind: 'valid';
      readonly attemptId: string;
      readonly orgId: string;
      readonly workspaceId: string;
    }
  | { readonly kind: 'invalid'; readonly reason: AttemptTokenRejection };

function sign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(PREFIX).update(body).digest();
}

/** A token for one attempt in its workspace, valid until `expiresAt`. */
export function mintAttemptToken(input: {
  readonly secret: string;
  readonly attemptId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly expiresAt: Date;
}): string {
  const payload: TokenPayload = {
    v: VERSION,
    a: input.attemptId,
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
 * Whether `token` was minted by this secret for `attemptId` and has not
 * expired. The attempt is the caller's -- the one the request's path names --
 * so a token for one attempt never opens another's routes. A valid token
 * answers the scope it was minted for.
 */
export function verifyAttemptToken(input: {
  readonly secret: string;
  readonly token: string;
  readonly attemptId: string;
  readonly now: Date;
}): AttemptTokenVerification {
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
  if (claims.a !== input.attemptId)
    return { kind: 'invalid', reason: 'attempt' };
  if (claims.x * 1000 <= input.now.getTime())
    return { kind: 'invalid', reason: 'expired' };
  return {
    kind: 'valid',
    attemptId: claims.a,
    orgId: claims.o,
    workspaceId: claims.w,
  };
}
