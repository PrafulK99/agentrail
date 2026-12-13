/**
 * The IP addresses a host name leads to, read from DNS: how a visitor's
 * address is refused when it leads to a private or internal one, or to none,
 * before anything is scanned. Also Brand Vault research's host
 * lookup: whether `status.`, `app.` or `api.` under the company's domain
 * resolves, when no URL found so far names that host.
 */
export interface AddressResolver {
  /** Every IPv4 and IPv6 address the name leads to; empty when it leads to none. */
  addressesOf(host: string): Promise<readonly string[]>;
}

/**
 * DNS did not answer in time, or answered that it could not look the name
 * up: nothing is known about the name, and asking again may work. `dnsCode`
 * is the resolver's own code (`ETIMEOUT`, `ESERVFAIL`, ...).
 */
export class AddressLookupUnavailableError extends Error {
  override readonly name = 'AddressLookupUnavailableError';

  constructor(
    readonly host: string,
    readonly dnsCode: string,
    options?: ErrorOptions,
  ) {
    super(`DNS could not look up ${host}: ${dnsCode}`, options);
  }
}
