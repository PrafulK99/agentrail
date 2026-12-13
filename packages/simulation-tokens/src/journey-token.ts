import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The journey token: what an agent journey's sandbox presents when it reports
 * its record back to the API.
 *
 * The API mints one when it starts a journey's sandbox and is the only party
 * that verifies it; the sandbox carries it without knowing what it is. It
 * lives beside the run token because it is the same kind of thing -- a signed
 * claim that carries its own validity, so checking one is arithmetic: the
 * signature, the journey it names, the clock. Nothing is looked up, and an API
 * restart loses nothing.
 *
 * **Its own prefix, signed with the body**, as every format here is: a journey
 * token opens only its own journey's report route, and no other format
 * relabelled with this prefix verifies.
 *
 * **What it gives up.** It stays valid until its expiry, the sandbox's own time
 * limit, however early its journey ended; a late report is refused by the
 * journey's state, not the token.
 */
const PREFIX = 'argus-journey-';

/**
 * How much longer than its sandbox's time limit a journey's token stays
 * valid, as a simulation's run token outlives its run by
 * `SIMULATION_RUN_TOKEN_MARGIN_SECONDS` (decided 2026-10-14). The token is
 * minted before the sandbox exists, so without it the token dies a moment
 * before the sandbox does, and a journey ending in that moment would have its
 * last report refused. A token that outlives its journey opens nothing: a
 * report for a journey that has ended is refused by the journey's state.
 */
export const AGENT_JOURNEY_TOKEN_MARGIN_SECONDS = 5 * 60;

/** Bumped when the payload's meaning changes. An unknown version is refused. */
const VERSION = 1;

interface TokenPayload {
  readonly v: number;
  /** The journey. */
  readonly j: string;
  /** Expiry, whole seconds since the epoch. */
  readonly x: number;
}

export type AgentJourneyTokenRejection =
  'malformed' | 'version' | 'signature' | 'journey' | 'expired';

export type AgentJourneyTokenVerification =
  | { readonly kind: 'valid' }
  | { readonly kind: 'invalid'; readonly reason: AgentJourneyTokenRejection };

function sign(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(PREFIX).update(body).digest();
}

/** A token for one journey, valid until `expiresAt`. */
export function mintAgentJourneyToken(input: {
  readonly secret: string;
  readonly journeyId: string;
  readonly expiresAt: Date;
}): string {
  const payload: TokenPayload = {
    v: VERSION,
    j: input.journeyId,
    x: Math.floor(input.expiresAt.getTime() / 1000),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  return `${PREFIX}${body}.${sign(input.secret, body).toString('base64url')}`;
}

/**
 * Whether `token` was minted by this secret for `journeyId` and has not
 * expired. The journey is the caller's -- the one the request names -- so a
 * token for one journey never reports another's.
 */
export function verifyAgentJourneyToken(input: {
  readonly secret: string;
  readonly token: string;
  readonly journeyId: string;
  readonly now: Date;
}): AgentJourneyTokenVerification {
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
  if (claims.j !== input.journeyId)
    return { kind: 'invalid', reason: 'journey' };
  if (claims.x * 1000 <= input.now.getTime())
    return { kind: 'invalid', reason: 'expired' };
  return { kind: 'valid' };
}
