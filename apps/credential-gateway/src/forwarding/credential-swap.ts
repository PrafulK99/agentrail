import type { IncomingHttpHeaders } from 'node:http';

import {
  CREDENTIAL_HEADERS,
  type ProviderEndpoint,
} from './provider-endpoint.js';

/** Infrastructure headers the internal ALB adds to provider requests. */
const ALB_HEADERS = [
  'x-amzn-trace-id',
  'x-forwarded-for',
  'x-forwarded-port',
  'x-forwarded-proto',
] as const;

/**
 * The swap this whole service exists to perform: the worthless token a
 * container holds comes off, the real key goes on.
 *
 * Both transports use this function. The ALB's tracing and forwarding
 * headers stop here, so providers do not receive the runner's address.
 *
 * `host` is rewritten because the container addressed us, not the provider,
 * and a provider fronted by a CDN routes on that header. Every header a
 * credential could have arrived in is removed first, not only the one this
 * provider reads: the token means nothing upstream, and leaving it on the
 * request hands a provider a second credential in a header it may well log.
 */
export function swapCredential(input: {
  readonly headers: IncomingHttpHeaders;
  readonly endpoint: ProviderEndpoint;
  readonly credential: string;
}): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = { ...input.headers };
  for (const name of [...CREDENTIAL_HEADERS, ...ALB_HEADERS])
    delete headers[name];
  headers.host = input.endpoint.host;
  headers[input.endpoint.credentialHeader] =
    `${input.endpoint.credentialPrefix}${input.credential}`;
  return headers;
}
