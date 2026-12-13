import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import { classifyIpAddress } from '@agentrail/contracts';
import { Agent, buildConnector } from 'undici';

/**
 * The `fetch` a connector inspection reaches the customer's servers with
 * (runtime LLD 26): every address it is sent to, the server's, its sign-in's,
 * a page's, or one a redirect names, must be public.
 *
 * The check is at the socket, in the connector of the dispatcher every
 * request goes through: a hostname is resolved once, every address it has is
 * classified by the shared destination policy, and the socket is opened to
 * the address that was checked, so nothing is resolved again between the
 * check and the connection. A literal address is classified as it is. A
 * redirect opens its own connection, so it is checked the same way. TLS still
 * authenticates the hostname the request named.
 */

/** An inspection was sent to a private or internal address, and refused. */
export class PrivateAddressError extends Error {
  override readonly name = 'PrivateAddressError';
  constructor() {
    // Never the address or the hostname: both come from the customer.
    super('the inspection was sent to a private or internal address');
  }
}

/** Resolving an inspection's address failed with something that is not an Error. */
export class InspectionAddressLookupError extends Error {
  override readonly name = 'InspectionAddressLookupError';
}

export interface PublicFetchOptions {
  /** Every address of a hostname. The system resolver unless a test says. */
  readonly resolve?: (hostname: string) => Promise<readonly string[]>;
  /** Whether an address may not be reached. The shared policy unless a test says. */
  readonly blocked?: (address: string) => boolean;
}

const systemResolve = async (hostname: string): Promise<readonly string[]> =>
  (await lookup(hostname, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

/** Anything not an IP address without a zone is blocked; the ranges are the shared policy's. */
const blockedByPolicy = (address: string): boolean =>
  isIP(address) === 0 ||
  address.includes('%') ||
  classifyIpAddress(address) === 'blocked';

export interface PublicFetch {
  readonly fetch: typeof globalThis.fetch;
  /** Closes the connections it keeps. */
  close(): Promise<void>;
}

export function publicFetch(options: PublicFetchOptions = {}): PublicFetch {
  const resolve = options.resolve ?? systemResolve;
  const blocked = options.blocked ?? blockedByPolicy;
  const base = buildConnector({});

  async function publicAddress(hostname: string): Promise<string> {
    const addresses =
      isIP(hostname) === 0 ? await resolve(hostname) : [hostname];
    const [first] = addresses;
    if (first === undefined || addresses.some(blocked))
      throw new PrivateAddressError();
    return first;
  }

  const connect: buildConnector.connector = (connection, callback) => {
    publicAddress(connection.hostname).then(
      (address) => {
        // The name the certificate is checked against: the one asked for.
        const servername =
          connection.servername ??
          (isIP(connection.hostname) === 0 ? connection.hostname : undefined);
        base(
          {
            ...connection,
            hostname: address,
            ...(servername === undefined ? {} : { servername }),
          },
          callback,
        );
      },
      (error: unknown) => {
        callback(
          error instanceof Error
            ? error
            : new InspectionAddressLookupError(
                'resolving an inspection address failed',
                { cause: error },
              ),
          null,
        );
      },
    );
  };
  const dispatcher = new Agent({ connect });

  return {
    fetch: async (input, init) => {
      try {
        return await globalThis.fetch(input, {
          ...init,
          // Node's fetch takes this dispatcher at run time; its type names
          // the copy of undici's types Node bundles, not the package's.
          dispatcher: dispatcher as unknown as NonNullable<
            RequestInit['dispatcher']
          >,
        });
      } catch (error: unknown) {
        // fetch names every network failure a TypeError; a refusal is ours
        // to name, so the inspection reports it rather than "unreachable".
        if (
          error instanceof TypeError &&
          error.cause instanceof PrivateAddressError
        )
          throw error.cause;
        throw error;
      }
    },
    close: () => dispatcher.close(),
  };
}
