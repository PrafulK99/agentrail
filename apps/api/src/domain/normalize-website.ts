import { isIP } from 'node:net';
import { domainWithoutSuffix } from '@agentrail/contracts/registrable-domain';
import { urlOf, websiteHost } from '@agentrail/contracts/site';

import { ApplicationError } from '../errors/index.js';

const WEBSITE_INPUT_MAX_LENGTH = 2_048;
// The longest name DNS carries in text form, and the bound every
// normalized_domain column enforces. A longer host reaching the database
// would fail its check constraint as an outage rather than a bad request.
const HOSTNAME_MAX_LENGTH = 253;
const PRIVATE_HOST_SUFFIXES = [
  '.home',
  '.internal',
  '.lan',
  '.local',
  '.localhost',
] as const;

export type WebsiteNormalizationFailure =
  | 'credentials_not_allowed'
  | 'hostname_not_public'
  | 'invalid_url'
  | 'no_company_name'
  | 'unsupported_protocol';

const WEBSITE_NORMALIZATION_MESSAGES: Record<
  WebsiteNormalizationFailure,
  string
> = {
  credentials_not_allowed:
    'This website address contains a user name or password. Enter it without them.',
  hostname_not_public:
    'This website is not on the public internet. Enter the address of a public website.',
  invalid_url:
    'This website address is not valid. Enter an address like example.com.',
  no_company_name: "Enter your company's website.",
  unsupported_protocol:
    'This website address must start with https:// or http://. Enter a web address.',
};

/**
 * An ApplicationError so the rejection reaches the caller as a 400 carrying
 * `INVALID_WEBSITE_URL`. Anything that is not an ApplicationError becomes an
 * InternalError in the error handler, which would answer a mistyped address
 * with a 500.
 */
export class WebsiteNormalizationError extends ApplicationError {
  readonly code = 'INVALID_WEBSITE_URL';
  readonly statusCode = 400;

  constructor(readonly reason: WebsiteNormalizationFailure) {
    super(WEBSITE_NORMALIZATION_MESSAGES[reason]);
  }
}

function parseWebsiteInput(input: string): URL {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > WEBSITE_INPUT_MAX_LENGTH) {
    throw new WebsiteNormalizationError('invalid_url');
  }

  const parsed = urlOf(trimmed);
  if (!parsed) throw new WebsiteNormalizationError('invalid_url');
  return parsed;
}

function normalizePublicHostname(hostname: string): string {
  // What a customer may enter is read by `websiteHost`, the rule the web
  // form's schema shares, as WHATWG URL reads a host (`example.com,` passes),
  // not `hostOf`'s DNS-name check. A host naming no domain (no dot) is not
  // public.
  const normalized = websiteHost(hostname);
  if (normalized === null) {
    throw new WebsiteNormalizationError('hostname_not_public');
  }
  if (normalized.length > HOSTNAME_MAX_LENGTH) {
    throw new WebsiteNormalizationError('invalid_url');
  }
  const unwrappedIp =
    normalized.startsWith('[') && normalized.endsWith(']')
      ? normalized.slice(1, -1)
      : normalized;

  if (
    isIP(unwrappedIp) !== 0 ||
    PRIVATE_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  ) {
    throw new WebsiteNormalizationError('hostname_not_public');
  }

  return normalized;
}

export function normalizeWebsite(input: string): {
  websiteUrl: string;
  normalizedDomain: string;
} {
  const parsed = parseWebsiteInput(input);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebsiteNormalizationError('unsupported_protocol');
  }
  if (parsed.username || parsed.password) {
    throw new WebsiteNormalizationError('credentials_not_allowed');
  }

  const normalizedDomain = normalizePublicHostname(parsed.hostname);
  parsed.hostname = normalizedDomain;
  parsed.search = '';
  parsed.hash = '';

  const websiteUrl = parsed.toString();
  if (websiteUrl.length > WEBSITE_INPUT_MAX_LENGTH) {
    throw new WebsiteNormalizationError('invalid_url');
  }

  return { websiteUrl, normalizedDomain };
}

/**
 * The organization's first name: the host without subdomains or its public
 * suffix, private suffixes included (`acme.example.com` is Acme, not Vercel),
 * as readiness lookups name a company (modules/agent-readiness/lookups-service.ts).
 * An Admin renames it later.
 */
export function companyNameOf(normalizedDomain: string): string {
  const label = domainWithoutSuffix(normalizedDomain, {
    privateSuffixes: true,
  });
  if (!label) throw new WebsiteNormalizationError('no_company_name');
  return label.charAt(0).toUpperCase() + label.slice(1);
}
