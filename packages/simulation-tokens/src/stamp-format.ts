import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The signed format a stamp takes, shared by every caller of an internal route.
 *
 * A stamp proves the caller holds a shared secret and made the stamp recently:
 * an HMAC over the caller's own name and the moment, never the secret itself.
 * Each kind of caller has its own prefix, and the signature covers it, so a
 * stamp made for one set of routes is refused by every other however their
 * secrets are configured. Not exported from the package: callers use the
 * named formats beside it.
 */

const VERSION = 1;

interface StampPayload {
  readonly v: number;
  /** The caller's own name. Data, not authority: it is recorded, not trusted. */
  readonly r: string;
  /** When it was made, in whole seconds since the epoch. */
  readonly t: number;
}

export type StampRejection = 'malformed' | 'version' | 'signature' | 'stale';

export type StampVerification =
  | { readonly kind: 'valid'; readonly callerId: string }
  | { readonly kind: 'invalid'; readonly reason: StampRejection };

/**
 * The signature covers the PREFIX as well as the body, so each format in this
 * package is a different domain rather than the same signed string wearing
 * another label.
 *
 * Without it, one secret configured for two of them -- several environment
 * names for a handful of secrets make that a configuration mistake rather than
 * an impossibility -- lets one credential be relabelled as another and
 * accepted.
 */
function sign(prefix: string, secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(prefix).update(body).digest();
}

export function mintStamp(
  prefix: string,
  input: {
    readonly secret: string;
    readonly callerId: string;
    readonly issuedAt: Date;
  },
): string {
  const payload: StampPayload = {
    v: VERSION,
    r: input.callerId,
    t: Math.floor(input.issuedAt.getTime() / 1000),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  return `${prefix}${body}.${sign(prefix, input.secret, body).toString('base64url')}`;
}

/**
 * `toleranceSeconds` is checked in both directions, because two hosts' clocks
 * disagree in both directions. A stamp from the future is a host running
 * fast, not an attack -- and refusing it would make a working host fail for a
 * reason nobody would find.
 */
export function verifyStamp(
  prefix: string,
  input: {
    readonly secret: string;
    readonly stamp: string;
    readonly now: Date;
    readonly toleranceSeconds: number;
  },
): StampVerification {
  if (!input.stamp.startsWith(prefix)) {
    return { kind: 'invalid', reason: 'malformed' };
  }
  const [body, signature, ...rest] = input.stamp
    .slice(prefix.length)
    .split('.');
  if (body === undefined || signature === undefined || rest.length > 0) {
    return { kind: 'invalid', reason: 'malformed' };
  }

  const expected = sign(prefix, input.secret, body);
  const presented = Buffer.from(signature, 'base64url');
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  ) {
    return { kind: 'invalid', reason: 'signature' };
  }

  // Past here the payload is content we have proved we wrote, and the cast is
  // sound rather than optimistic: the signature covers the domain, the version
  // is checked, and the single mint site builds the payload from a typed
  // literal, so every field is present by construction.
  //
  // That chain matters. Before the domain was signed, a run token's payload
  // reached here missing its `t` field, and `Math.abs(now - NaN)` is `NaN`,
  // which is neither greater nor less than the tolerance -- so the staleness
  // check ran and enforced nothing. A shape check here would be unreachable
  // now; what stops that class returning is the signature and the type.
  const payload: unknown = JSON.parse(
    Buffer.from(body, 'base64url').toString('utf8'),
  );
  const claims = payload as StampPayload;
  if (claims.v !== VERSION) return { kind: 'invalid', reason: 'version' };

  const age = Math.abs(input.now.getTime() - claims.t * 1000);
  if (age > input.toleranceSeconds * 1000) {
    return { kind: 'invalid', reason: 'stale' };
  }

  return { kind: 'valid', callerId: claims.r };
}
