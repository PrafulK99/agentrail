/**
 * Bytes of a body the network proxy recorded
 * (`agentrail/apps/simulation-runner/images/base/network-proxy/exchange_record.py`):
 * one kept as base64 by what it decodes to, one kept as text by its UTF-8
 * length, and one not kept (off the product's hosts) by the size the proxy
 * wrote. The proxy records the decoded body, so a compressed page counts at
 * its full size. Zero when the message had no body. Shared by the Runs
 * page's network rows and judging's product steps.
 */
export function bodySize(message: {
  readonly body?: string | undefined;
  readonly bodyEncoding?: 'base64' | undefined;
  readonly bodyBytes?: number | undefined;
}): number {
  if (message.bodyBytes !== undefined) return message.bodyBytes;
  if (message.body === undefined) return 0;
  return message.bodyEncoding === 'base64'
    ? Buffer.from(message.body, 'base64').byteLength
    : Buffer.byteLength(message.body, 'utf8');
}
