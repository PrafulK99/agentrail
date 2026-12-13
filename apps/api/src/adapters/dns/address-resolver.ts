import { Resolver } from 'node:dns/promises';

import {
  AddressLookupUnavailableError,
  type AddressResolver,
} from '../../ports/address-resolver.js';

/** The name exists with no address of that kind, or does not exist at all. */
const NO_ADDRESS = new Set(['ENODATA', 'ENOTFOUND']);

/** Answers that say nothing about the name: asking again may work. */
const UNAVAILABLE = new Set([
  'ETIMEOUT',
  'ESERVFAIL',
  'ECONNREFUSED',
  'EREFUSED',
]);

function dnsCodeOf(error: unknown): string | undefined {
  return error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

/**
 * Looks a name up in DNS, IPv4 and IPv6 together, each bounded by
 * `timeoutMs` and asked once: a retry is the visitor's to make.
 *
 * Both answers are needed: a name whose IPv6 answer timed out could lead to
 * a private IPv6 address, so a partial answer is never taken as the whole.
 */
export function createDnsAddressResolver(config: {
  readonly timeoutMs: number;
  /**
   * The DNS servers to ask (`host:port`); the system's when absent, as in
   * every deployment. Only the adapter's test passes its own, a local
   * server whose answers it chooses.
   */
  readonly servers?: readonly string[];
}): AddressResolver {
  const resolver = new Resolver({ timeout: config.timeoutMs, tries: 1 });
  if (config.servers) resolver.setServers([...config.servers]);
  const ask = async (
    host: string,
    lookup: (name: string) => Promise<string[]>,
  ): Promise<readonly string[]> => {
    try {
      return await lookup(host);
    } catch (error) {
      const code = dnsCodeOf(error);
      if (code && NO_ADDRESS.has(code)) return [];
      if (code && UNAVAILABLE.has(code))
        throw new AddressLookupUnavailableError(host, code, { cause: error });
      throw error;
    }
  };
  return {
    async addressesOf(host) {
      const [v4, v6] = await Promise.all([
        ask(host, (name) => resolver.resolve4(name)),
        ask(host, (name) => resolver.resolve6(name)),
      ]);
      return [...v4, ...v6];
    },
  };
}
