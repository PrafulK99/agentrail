/**
 * Something the site did that the collector records against it instead of
 * ending the scan. `reason` is the code the evidence stores, such as
 * `destination.blocked`; `errorReason` reads it back.
 */
export class SiteFailureError extends Error {
  override readonly name: string = 'SiteFailureError';
  readonly reason: string;

  constructor(reason: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

/** A DNS answer that is not a well-formed reply to the query sent. */
export class InvalidDnsPacketError extends SiteFailureError {
  override readonly name = 'InvalidDnsPacketError';

  constructor(options?: ErrorOptions) {
    super(
      'dns.invalid_packet',
      'Reading a DNS answer failed: the resolver sent a malformed packet',
      options,
    );
  }
}

/** The container's resolver settings name no DNS server to query. */
export class ResolverConfigurationError extends Error {
  override readonly name = 'ResolverConfigurationError';
}

/** A page was to be read in Chrome, and playwright-core is not installed. */
export class BrowserUnavailableError extends Error {
  override readonly name = 'BrowserUnavailableError';
}

/**
 * A local scan was asked to connect through something that does not check
 * the URL policy at the socket: Node's own fetch (`productionNetwork`) or
 * Chrome, which resolves and connects for itself. A public site could steer
 * either into the user's own network, so the scan refuses to start.
 */
export class UnguardedConnectionError extends Error {
  override readonly name = 'UnguardedConnectionError';
}

/** A hosted scan was started without the network behind its firewall. */
export class NetworkRequiredError extends Error {
  override readonly name = 'NetworkRequiredError';
}

/** Chrome would not start (its launch failed or timed out): the collector's failure, not the site's. */
export class ChromeStartError extends Error {
  override readonly name = 'ChromeStartError';
}

/**
 * A page read in Chrome that the scan's stop abandoned later failed in a way
 * neither the stop nor the site explains: a bug in the read, surfaced when
 * the renderer closes.
 */
export class AbandonedReadError extends Error {
  override readonly name = 'AbandonedReadError';
}

/** The Chrome the collector started is not the version it pins. */
export class ChromeVersionError extends Error {
  override readonly name = 'ChromeVersionError';
}

/** A DNS record type the collector was asked for has no type number. */
export class DnsQueryTypeError extends Error {
  override readonly name = 'DnsQueryTypeError';
}

/**
 * An adapter asked for a metadata read the collector does not make: the
 * collector's own bug, not the site's.
 */
export class MetadataOperationError extends Error {
  override readonly name = 'MetadataOperationError';
}

/** A capture the collector made is missing from its own records: a bug. */
export class CaptureNotRecordedError extends Error {
  override readonly name = 'CaptureNotRecordedError';
}

/**
 * The scan stopped (its deadline, or a stop) while a page was being read in
 * Chrome; `browserReason` records it as the stop's reason.
 */
export class CollectionStoppedError extends Error {
  override readonly name = 'CollectionStoppedError';
}
