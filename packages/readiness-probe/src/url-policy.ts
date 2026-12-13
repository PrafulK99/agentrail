import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { classifyIpAddress } from '@agentrail/agent-readiness';
import { SiteFailureError } from './errors.js';
import { hasCredentialQuery } from './redaction.js';

/**
 * Which URLs and addresses a scan may reach. It is asked before every read
 * (the URL, on every redirect hop) and again for every address a hostname
 * resolves to, so neither a link nor a redirect nor a DNS answer can steer
 * the scan somewhere the policy refuses.
 */
export interface UrlPolicy {
  /** `hosted` for a scan run for someone else; `local` for one run on the user's own machine. */
  readonly mode: 'hosted' | 'local';
  /** Whether a URL may name an explicit port (`http://localhost:3000`). */
  readonly allowsPorts: boolean;
  /** Whether an IP address (no zone) may be reached. */
  readonly admitsAddress: (address: string) => boolean;
}

/**
 * Cloud metadata services, refused under every policy and whatever the
 * target: the link-local ranges (`169.254.0.0/16`, AWS, GCP and Azure's
 * `169.254.169.254` inside it, and `fe80::/10`), AWS's IPv6 endpoint and
 * Azure's wire server. Their names are refused before they are resolved.
 */
const METADATA_ADDRESSES = new Set(['fd00:ec2::254', '168.63.129.16']);
const METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
]);

/** The address as the network reads it: an IPv4-mapped IPv6 address is its IPv4 address. */
function parsed(address: string) {
  return ipaddr.process(address);
}

function alwaysBlocked(address: string): boolean {
  const ip = parsed(address);
  return (
    ip.range() === 'linkLocal' ||
    METADATA_ADDRESSES.has(ip.toNormalizedString()) ||
    METADATA_ADDRESSES.has(ip.toString())
  );
}

/** Loopback, RFC 1918 or IPv6 unique-local: a machine of the user's own. */
function ownNetwork(address: string): boolean {
  return ['loopback', 'private', 'uniqueLocal'].includes(
    parsed(address).range(),
  );
}

function ipAddress(address: string): boolean {
  return isIP(address) !== 0 && !address.includes('%');
}

/**
 * The collector's policy for a scan run for someone else: public unicast
 * addresses only (`classifyIpAddress`), and no explicit port. The worker's
 * firewall is the second wall behind it.
 */
export const hostedUrlPolicy: UrlPolicy = Object.freeze({
  mode: 'hosted' as const,
  allowsPorts: false,
  admitsAddress: (address: string) =>
    ipAddress(address) &&
    !alwaysBlocked(address) &&
    classifyIpAddress(address) === 'public',
});

/** A local scan of a public target: held to the hosted policy. */
const hostedLocalPolicy: UrlPolicy = Object.freeze({
  ...hostedUrlPolicy,
  mode: 'local' as const,
});

/** Whether a scan's address is on the user's own machine or network. */
function ownTarget(target: URL): boolean {
  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  return (
    ipAddress(hostname) && !alwaysBlocked(hostname) && ownNetwork(hostname)
  );
}

/**
 * The policy for a scan run on the user's own machine, decided by the
 * address it was asked to scan:
 * - a target on the user's own machine or network (`localhost`, loopback,
 *   RFC 1918 or unique-local, as written in the URL) may be read on any
 *   port, and so may every loopback and private address it leads to;
 * - a public target is held to the hosted policy on every URL it leads to
 *   (links, OpenAPI `servers`, MCP endpoints, catalogs, redirects), so a
 *   public site cannot steer the scan into the user's own network.
 * Cloud metadata and link-local addresses are refused either way.
 */
export function localUrlPolicy(input: { primaryTarget: string }): UrlPolicy {
  if (!ownTarget(new URL(input.primaryTarget))) return hostedLocalPolicy;
  return Object.freeze({
    mode: 'local' as const,
    allowsPorts: true,
    admitsAddress: (address: string) =>
      ipAddress(address) &&
      !alwaysBlocked(address) &&
      (ownNetwork(address) || classifyIpAddress(address) === 'public'),
  });
}

const invalidUrl = (problem: string) =>
  new SiteFailureError(
    'destination.invalid_url',
    `Checking an address before reading it failed: ${problem}`,
  );
const blocked = (problem: string) =>
  new SiteFailureError(
    'destination.blocked',
    `Checking an address before reading it failed: ${problem}`,
  );

/**
 * A URL as the scan reads it, once the policy admits it: HTTP(S), no
 * credentials, no port unless the policy allows ports, and no address or
 * metadata name the policy refuses. The fragment is dropped.
 */
export function canonicalUrl(value: string, policy: UrlPolicy): URL {
  if (value.length > 2048)
    throw invalidUrl('it is longer than 2048 characters');
  const url = new URL(value);
  if (url.href.length > 2048)
    throw invalidUrl('it is longer than 2048 characters');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    hasCredentialQuery(url)
  )
    throw invalidUrl('it is not HTTP, or carries credentials');
  if (url.port && !policy.allowsPorts) throw invalidUrl('it names a port');
  url.hash = '';
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTNAMES.has(hostname.replace(/\.$/, '')))
    throw blocked('it is a cloud metadata service');
  if (isIP(hostname) && !policy.admitsAddress(hostname))
    throw blocked('it is a private or internal address');
  return url;
}
