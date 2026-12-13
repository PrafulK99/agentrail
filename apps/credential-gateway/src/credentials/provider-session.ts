import { createHash, randomBytes } from 'node:crypto';

import { SIMULATION_RUN_TOKEN_MARGIN_SECONDS } from '@agentrail/simulation-tokens';

const MAX_HELD_SESSIONS = 256;

function sessionCacheKey(
  provider: string,
  endpoint: ProviderEndpoint,
  key: string,
): string {
  const keyDigest = createHash('sha256').update(key).digest('hex');
  return `${provider}:${endpoint.secure ? 'https' : 'http'}://${endpoint.host}:${String(endpoint.port)}:${keyDigest}`;
}

import type { ProviderEndpoint } from '../forwarding/provider-endpoint.js';
import type { ReadAnswer } from '../forwarding/refusal-hold.js';

/**
 * Sessions for a provider whose key is only ever traded for one: Cursor.
 *
 * Measured: Cursor sends its key once, `POST /auth/exchange_user_api_key` with
 * a body of `{}`, and gets back `{accessToken, refreshToken}`, JWTs that live
 * an hour; every later call carries `Bearer <accessToken>`. A container that
 * held those would hold a working credential for our account for up to an
 * hour after its run, and its home -- the host's disk -- keeps them in
 * `~/.config/cursor/auth.json`. the credential rules forbid both.
 *
 * So the container never sees one. This gateway trades the real key for a
 * session itself, keeps one per provider, and puts it on every call; the
 * container's own trade is answered here with look-alikes of it. Nothing is
 * remembered that a restart loses: a gateway that comes back up trades again
 * on the next call, and a run in flight never notices, because its address
 * still carries its run token and its stand-ins were never checked.
 *
 * A session is traded again when it would not outlive the run asking for it,
 * so no call can be handed a token that dies before its run does -- unless the
 * run is longer than any session can last (a budget may be hours; a session is
 * one). Then the session held serves until it has less life left than a fresh
 * trade would give, less the run token's own margin: a long run trades once
 * every few minutes, never on every call, and no call gets a session nearer
 * its end than that margin.
 */

const MARGIN_MS = SIMULATION_RUN_TOKEN_MARGIN_SECONDS * 1000;

export type SessionResult =
  | { readonly kind: 'session'; readonly accessToken: string }
  | { readonly kind: 'failed'; readonly reason: string }
  /**
   * The provider answered the trade with a refusal status. Kept whole, not
   * collapsed into `failed`, so that each run waiting on the trade can judge
   * it -- a rate limit it waits out under its own token -- for itself.
   */
  | {
      readonly kind: 'refused';
      readonly reason: string;
      readonly answer: ReadAnswer;
    };

export interface ProviderSessions {
  /** A session token for this provider that outlives `until`. */
  tokenFor(input: {
    readonly provider: string;
    readonly endpoint: ProviderEndpoint & {
      readonly session: { readonly exchangePath: string };
    };
    readonly key: string;
    readonly until: Date;
  }): Promise<SessionResult>;
}

interface Held {
  readonly accessToken: string;
  readonly expiresAt: Date;
  /** When it was traded, which with its expiry says how long one lasts. */
  readonly tradedAt: number;
}

/** Whether a held session may go on a call for a run ending at `until`. */
function serves(current: Held, until: Date, now: number): boolean {
  const lifetime = current.expiresAt.getTime() - current.tradedAt;
  const needed = Math.min(until.getTime(), now + lifetime - MARGIN_MS);
  return current.expiresAt.getTime() > needed;
}

type Traded =
  | { readonly kind: 'held'; readonly held: Held }
  | Extract<SessionResult, { kind: 'failed' | 'refused' }>;

export function createProviderSessions(deps: {
  readonly headersTimeoutMs: number;
  /** Wall clock, in milliseconds. */
  readonly now: () => number;
}): ProviderSessions {
  const held = new Map<string, Held>();
  // One trade at a time per provider: every run starting together would
  // otherwise trade the same key at once.
  const trading = new Map<string, Promise<Traded>>();

  return {
    async tokenFor({ provider, endpoint, key, until }) {
      const cacheKey = sessionCacheKey(provider, endpoint, key);
      const current = held.get(cacheKey);
      if (current !== undefined && serves(current, until, deps.now())) {
        return { kind: 'session', accessToken: current.accessToken };
      }
      let trade = trading.get(cacheKey);
      if (trade === undefined) {
        trade = exchange(endpoint, key, deps).finally(() => {
          trading.delete(cacheKey);
        });
        trading.set(cacheKey, trade);
      }
      const traded = await trade;
      if (traded.kind !== 'held') return traded;
      if (!held.has(cacheKey) && held.size >= MAX_HELD_SESSIONS) {
        const oldestKey = held.keys().next().value;
        if (oldestKey !== undefined) held.delete(oldestKey);
      }
      held.set(cacheKey, traded.held);
      return { kind: 'session', accessToken: traded.held.accessToken };
    },
  };
}

async function exchange(
  endpoint: ProviderEndpoint & {
    readonly session: { readonly exchangePath: string };
  },
  key: string,
  deps: { readonly headersTimeoutMs: number; readonly now: () => number },
): Promise<Traded> {
  const scheme = endpoint.secure ? 'https' : 'http';
  let response: Response;
  try {
    response = await fetch(
      `${scheme}://${endpoint.host}:${String(endpoint.port)}${endpoint.session.exchangePath}`,
      {
        method: 'POST',
        headers: {
          [endpoint.credentialHeader]: `${endpoint.credentialPrefix}${key}`,
          'content-type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(deps.headersTimeoutMs),
      },
    );
  } catch (error: unknown) {
    // fetch rejects for the network (a TypeError) and for the timeout; a
    // refusal is a status, read below. Anything else is not ours to name.
    const unreachable =
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === 'TimeoutError');
    if (!unreachable) throw error;
    return {
      kind: 'failed',
      reason: `${endpoint.host} could not be reached to open a session: ${error.message}`,
    };
  }
  if (!response.ok) {
    // fetch has already undone any compression, so the body is plain.
    const headers: Record<string, string> = Object.fromEntries(
      response.headers,
    );
    delete headers['content-encoding'];
    return {
      kind: 'refused',
      reason: `${endpoint.host} refused to open a session: ${String(response.status)}`,
      answer: {
        status: response.status,
        statusMessage: response.statusText,
        headers,
        rawHeaders: Object.entries(headers).flat(),
        body: Buffer.from(await response.arrayBuffer()),
        at: deps.now(),
      },
    };
  }
  let accessToken: unknown;
  let expiresAt: Date | undefined;
  try {
    // Parsed as unknown: valid JSON need not be an object, and `null` is.
    accessToken = fieldOf(await response.json(), 'accessToken');
    expiresAt =
      typeof accessToken === 'string' ? expiryOf(accessToken) : undefined;
  } catch (error: unknown) {
    // The answer, or the token's claims, was not JSON. Anything else is not
    // ours to name.
    if (!(error instanceof SyntaxError)) throw error;
    return {
      kind: 'failed',
      reason: `${endpoint.host} answered a session trade with something that is not a session`,
    };
  }
  if (typeof accessToken !== 'string' || expiresAt === undefined) {
    return {
      kind: 'failed',
      reason: `${endpoint.host} opened a session without an access token that says when it expires`,
    };
  }
  return {
    kind: 'held',
    held: { accessToken, expiresAt, tradedAt: deps.now() },
  };
}

/** A JWT's `exp`, read without checking its signature: it is ours to use. */
function expiryOf(token: string): Date | undefined {
  const payload = token.split('.')[1];
  if (payload === undefined) return undefined;
  const exp = fieldOf(
    JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    'exp',
  );
  return typeof exp === 'number' ? new Date(exp * 1000) : undefined;
}

/** A field of a parsed JSON value, which may be anything JSON can be. */
function fieldOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * What the container is given instead of a session token: the same header
 * and claims, so a client that reads them finds what it expects, and a
 * signature that is random bytes, so it is worth nothing anywhere. The run is
 * known by the token in its address, never by this.
 */
export function standInFor(accessToken: string): string {
  const [header = '', payload = ''] = accessToken.split('.');
  return `${header}.${payload}.${randomBytes(32).toString('base64url')}`;
}
