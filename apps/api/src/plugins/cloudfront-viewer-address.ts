import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';

const ORIGIN_HEADER = 'x-argus-origin-verify';
const VIEWER_ADDRESS_HEADER = 'cloudfront-viewer-address';
const VIEWER_JA4_HEADER = 'cloudfront-viewer-ja4-fingerprint';
const VIEWER_ASN_HEADER = 'cloudfront-viewer-asn';
const VIEWER_COUNTRY_HEADER = 'cloudfront-viewer-country';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * The viewer's JA4 TLS fingerprint, only when CloudFront sent it behind a
     * verified `X-Argus-Origin-Verify`; anyone can send the header itself.
     */
    cloudFrontJa4: string | undefined;
    /** The viewer's network ASN, on the same terms as `cloudFrontJa4`. */
    cloudFrontAsn: number | undefined;
    /** The viewer's ISO 3166-1 alpha-2 country, on the same terms. */
    cloudFrontCountry: string | undefined;
  }
}

/** A positive integer ASN as CloudFront writes it in decimal, else nothing. */
function asnFromHeader(value: string | string[] | undefined) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/u.test(value))
    return undefined;
  const asn = Number(value);
  return asn <= 4_294_967_295 ? asn : undefined;
}

/** Two uppercase letters, as CloudFront writes a country, else nothing. */
function countryFromHeader(value: string | string[] | undefined) {
  return typeof value === 'string' && /^[A-Z]{2}$/u.test(value)
    ? value
    : undefined;
}

/** CloudFront sends an address and source port. The last colon separates the port. */
function ipFromViewerAddress(value: string): string | undefined {
  const portSeparator = value.lastIndexOf(':');
  if (portSeparator === -1) return undefined;
  const host = value.slice(0, portSeparator);
  const ip =
    host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  return isIP(ip) === 0 ? undefined : ip;
}

/** Authenticate CloudFront's viewer address before any rate limit or recorder reads it. */
export function installCloudFrontViewerAddress<
  Logger extends FastifyBaseLogger,
>(
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression<RawServerDefault>,
    RawReplyDefaultExpression<RawServerDefault>,
    Logger
  >,
  originSecret: string | undefined,
): void {
  const expected =
    originSecret === undefined ? undefined : Buffer.from(originSecret);
  app.decorateRequest('cloudFrontJa4', undefined);
  app.decorateRequest('cloudFrontAsn', undefined);
  app.decorateRequest('cloudFrontCountry', undefined);
  app.addHook('onRequest', (request, _reply, done) => {
    const header = request.headers[ORIGIN_HEADER];
    delete request.headers[ORIGIN_HEADER];
    // The original headers also go to request recorders and SDKs.
    const rawHeaders = request.raw.rawHeaders;
    for (let index = rawHeaders.length - 2; index >= 0; index -= 2) {
      if (rawHeaders[index]?.toLowerCase() === ORIGIN_HEADER)
        rawHeaders.splice(index, 2);
    }

    const received =
      typeof header === 'string' ? Buffer.from(header) : undefined;
    const verified =
      expected !== undefined &&
      received?.length === expected.length &&
      timingSafeEqual(received, expected);
    if (verified) {
      const address = request.headers[VIEWER_ADDRESS_HEADER];
      const ip =
        typeof address === 'string' ? ipFromViewerAddress(address) : undefined;
      if (ip !== undefined) Object.defineProperty(request, 'ip', { value: ip });
      const ja4 = request.headers[VIEWER_JA4_HEADER];
      if (typeof ja4 === 'string' && ja4.length > 0)
        request.cloudFrontJa4 = ja4;
      request.cloudFrontAsn = asnFromHeader(request.headers[VIEWER_ASN_HEADER]);
      request.cloudFrontCountry = countryFromHeader(
        request.headers[VIEWER_COUNTRY_HEADER],
      );
    }
    done();
  });
}
