import ipaddr from 'ipaddr.js';

// Conservative public-unicast policy, IANA special-purpose registries 2025-10-09.
// https://www.iana.org/assignments/iana-ipv4-special-registry/
// https://www.iana.org/assignments/iana-ipv6-special-registry/
// Translation/tunnelling and all special-purpose ranges are denied, including
// globally reachable exceptions: readiness does not need those services.
//
// One list for every wall in front of a private address: the readiness
// collector refuses to fetch one, and services that scan untrusted URLs
// check against this list before connecting. Here, in readiness contracts,
// because each of those may import this package.
export const DESTINATION_POLICY_VERSION = 'iana-2025-10-09-conservative-v1';
/**
 * Every IPv4 range `classifyIpAddress` blocks. Code that refuses the same
 * ranges but may not import this package (a firewall definition) reads them
 * from `destination-policy/blocked-ipv4-ranges.json` beside `src/`;
 * test/destination-policy.test.ts keeps that file equal to this list.
 */
export const BLOCKED_IPV4_RANGES: readonly string[] = [
  '168.63.129.16/32',
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
];
const v4Denied = BLOCKED_IPV4_RANGES.map((cidr) => ipaddr.IPv4.parseCIDR(cidr));
const v6Denied = [
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '2620:4f:8000::/48',
  '3fff::/20',
].map((cidr) => ipaddr.IPv6.parseCIDR(cidr));

/**
 * Whether an IP address may be reached. The caller has already checked it is
 * an IP address with no zone (`node:net`'s `isIP`, which this package may not
 * import): only then does `ipaddr.parse` read it as the network would.
 */
export function classifyIpAddress(address: string): 'public' | 'blocked' {
  const parsed = ipaddr.parse(address);
  if (parsed instanceof ipaddr.IPv4)
    return v4Denied.some((range) => parsed.match(range)) ? 'blocked' : 'public';
  if (!parsed.match(ipaddr.IPv6.parseCIDR('2000::/3'))) return 'blocked';
  return v6Denied.some((range) => parsed.match(range)) ? 'blocked' : 'public';
}
