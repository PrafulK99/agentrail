import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import { SiteFailureError } from './errors.js';
import { systemResolver, type Network } from './types.js';
import type { UrlPolicy } from './url-policy.js';

const systemLookup = async (hostname: string): Promise<readonly string[]> =>
  (await lookup(hostname, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

/** The policy each network `guardedNetwork` made checks at the socket. */
const socketPolicies = new WeakMap<Network, UrlPolicy>();

/** Whether `network` checks `policy` at the socket (`guardedNetwork(policy)`). */
export function checksAtSocket(network: Network, policy: UrlPolicy): boolean {
  return socketPolicies.get(network) === policy;
}

/**
 * The network for a scan on the user's own machine, where no firewall stands
 * behind the URL policy. The check is at the socket, in the connector every
 * request goes through: a hostname is resolved once, every address it has
 * must be one the policy admits, and the socket is opened to the address that
 * was checked, so nothing is resolved again between the check and the
 * connection (no DNS rebinding). Each redirect opens its own connection and is
 * checked the same way. TLS still authenticates the hostname the request
 * named.
 *
 * It covers the HTTP path only: every request the probe makes from Node.
 * Chrome resolves and connects for itself, outside it, so a local scan opens
 * no page in Chrome (`createRenderer` refuses one) until Chrome's traffic is
 * routed through this check.
 */
export function guardedNetwork(
  policy: UrlPolicy,
  resolve: (hostname: string) => Promise<readonly string[]> = systemLookup,
): Network {
  const base = buildConnector({});

  async function admitted(hostname: string): Promise<string> {
    const bare = hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(bare) === 0 ? await resolve(bare) : [bare];
    const refused = addresses.find((a) => !policy.admitsAddress(a));
    const [first] = addresses;
    if (refused !== undefined || first === undefined)
      throw new SiteFailureError(
        'destination.blocked',
        'Connecting to an address failed: it is a private or internal address',
      );
    return first;
  }

  const connect: buildConnector.connector = (connection, callback) => {
    admitted(connection.hostname).then(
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
            : new SiteFailureError(
                'dns.lookup_failed',
                'Resolving a hostname failed',
                { cause: error },
              ),
          null,
        );
      },
    );
  };
  const dispatcher = new Agent({ connect });

  const network: Network = {
    // The package's own fetch with the package's own dispatcher: Node's
    // global fetch bundles another undici, whose version follows Node's.
    fetch: (input, init) =>
      undiciFetch(input as Parameters<typeof undiciFetch>[0], {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      }),
    lookup: resolve,
    dnsServer: systemResolver(),
  };
  socketPolicies.set(network, policy);
  return network;
}
