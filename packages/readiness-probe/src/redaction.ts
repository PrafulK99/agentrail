import {
  retainPaymentRequired,
  retainPaymentChallenges,
} from './payment-headers.js';
import {
  parseDispositionType,
  parseLinkFields,
  parseMetadataChallenges,
} from '@agentrail/agent-readiness';
import {
  hasAgentReadinessCredentialQuery,
  type HeaderFields,
} from '@agentrail/readiness-contracts';
const retainedHeaders = new Set([
  'content-signal',
  'content-type',
  'content-length',
  'content-encoding',
  'cache-control',
  'etag',
  'last-modified',
  'vary',
  'allow',
  'x-robots-tag',
  'server',
  'access-control-allow-origin',
  // What the read-only probes look at: the methods an endpoint allows, how
  // long to wait, and a view page's Content-Security-Policy.
  'access-control-allow-methods',
  'retry-after',
  'content-security-policy',
]);
/** Rate-limit fields: the IETF RateLimit fields and the older X-RateLimit-* ones. */
const rateLimitHeader = /^(?:x-)?ratelimit(?:-[a-z0-9-]+)?$/;
export const hasCredentialQuery = hasAgentReadinessCredentialQuery;
function retainLinks(value: string, responseUrl: string): HeaderFields {
  const fields: { name: string; value: string }[] = [];
  const parsed = parseLinkFields([value], responseUrl);
  let omitted = !parsed.complete;
  for (const link of parsed.links) {
    const safeUri = (uri: string) => {
      if (!URL.canParse(uri, responseUrl)) return false;
      const url = new URL(uri, responseUrl);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !hasCredentialQuery(url) &&
        url.href.length <= 2048
      );
    };
    let safe = safeUri(link.url) && safeUri(link.context);
    const parameters: string[] = [];
    for (const parameter of link.parameters) {
      const uriValued =
        parameter.name === 'anchor' ||
        !['rel', 'type', 'hreflang', 'title', 'title*', 'media'].includes(
          parameter.name,
        );
      if (
        parameter.name === 'rel' &&
        parameter.value
          .split(/\s+/u)
          .some((rel) => rel.includes(':') && !safeUri(rel))
      )
        safe = false;
      if (uriValued && !safeUri(parameter.value)) safe = false;
      parameters.push(
        parameter.name +
          '="' +
          parameter.value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') +
          '"',
      );
    }
    if (!safe) {
      omitted = true;
      continue;
    }
    fields.push({
      name: 'link',
      value: '<' + link.url + '>' + parameters.map((p) => '; ' + p).join(''),
    });
  }
  if (omitted)
    fields.push({ name: 'x-agentrail-link-coverage', value: 'incomplete' });
  return fields;
}
export function retainHeaders(
  raw: readonly string[],
  responseUrl?: string,
): HeaderFields {
  const fields: { name: string; value: string }[] = [];
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i]?.toLowerCase(),
      value = raw[i + 1];
    if (name === 'payment-required' && value !== undefined) {
      const retained = retainPaymentRequired(value);
      fields.push(
        retained === null
          ? { name: 'x-agentrail-payment-coverage', value: 'incomplete' }
          : { name, value: retained },
      );
    }
    if (name === 'www-authenticate' && value !== undefined) {
      if (/(?:^|,)\s*Payment(?:\s|$)/i.test(value)) {
        const payment = retainPaymentChallenges(value);
        if (payment === null)
          fields.push({
            name: 'x-agentrail-payment-coverage',
            value: 'incomplete',
          });
        else
          for (const challenge of payment)
            fields.push({ name, value: challenge });
      }
      const parsed = parseMetadataChallenges([value]);
      for (const challenge of parsed.challenges.filter(
        (c) => c.scheme.toLowerCase() !== 'payment',
      ))
        fields.push({
          name: 'www-authenticate',
          value:
            challenge.scheme +
            (challenge.resourceMetadata
              ? ' resource_metadata="' + challenge.resourceMetadata + '"'
              : ''),
        });
      if (
        !parsed.complete &&
        (!/^\s*Payment\s/i.test(value) ||
          parsed.challenges.some((c) => c.scheme.toLowerCase() !== 'payment'))
      )
        fields.push({
          name: 'x-agentrail-challenge-coverage',
          value: 'incomplete',
        });
    }
    if (name === 'link' && value !== undefined && responseUrl)
      fields.push(...retainLinks(value, responseUrl));
    // Whether the answer asks to be saved (RFC 6266): the decision a page
    // read skips a download by. The filename, the site's own, is not kept.
    if (name === 'content-disposition' && value !== undefined) {
      const disposition = parseDispositionType(value);
      if (disposition) fields.push({ name, value: disposition });
    }
    if (
      name &&
      value !== undefined &&
      (retainedHeaders.has(name) || rateLimitHeader.test(name))
    )
      fields.push({ name, value });
  }
  return fields;
}
export function safeEvidenceUrl(value: string): string {
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.hash = '';
  for (const key of url.searchParams.keys())
    if (
      hasAgentReadinessCredentialQuery(
        new URL(`https://redaction.invalid/?${encodeURIComponent(key)}=x`),
      )
    )
      url.searchParams.set(key, 'REDACTED');
  return url.href;
}
