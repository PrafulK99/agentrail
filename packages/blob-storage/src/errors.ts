/**
 * Every failure this package raises on purpose. Catch a subclass to handle one
 * kind, or this class for anything from storage. Anything else that escapes
 * the package -- a `TypeError`, an abort reason -- is not a storage condition
 * and is left as it was thrown.
 */
export abstract class BlobStorageError extends Error {
  protected constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The key already holds different bytes. */
export class BlobConflictError extends BlobStorageError {
  constructor() {
    super('Blob key already exists with different bytes');
  }
}

/** Bytes, stored metadata, or a backend's description of them do not match. */
export class BlobIntegrityError extends BlobStorageError {
  constructor(options?: ErrorOptions) {
    super('Blob body does not match declared integrity', options);
  }
}

/** Nothing is stored under the locator. */
export class BlobNotFoundError extends BlobStorageError {
  constructor() {
    super('Blob was not found');
  }
}

export type BlobBackendOperation =
  'head' | 'get' | 'create' | 'list' | 'delete';

export interface BlobBackendDetails {
  /** HTTP status S3 answered with; null when there was no answer. */
  readonly httpStatus: number | null;
  /** S3's error code, such as `AccessDenied` or `SlowDown`. */
  readonly providerCode: string | null;
  /** What AWS support asks for to find the request. */
  readonly requestId: string | null;
  readonly extendedRequestId: string | null;
  /** Node's code for a request that never got an answer, such as `ECONNRESET`. */
  readonly networkCode: string | null;
  /** The SDK error's class name, such as `TimeoutError`. */
  readonly sdkErrorName: string | null;
}

/**
 * S3 refused a request, or the request never got an answer. Carries only
 * fields that are safe to log, and deliberately not the SDK's error: its
 * message can hold a URL with credentials in the query, and S3 copies its
 * whole error body onto it, which for a signature mismatch includes the
 * canonical request and so the session token.
 */
export class BlobBackendError extends BlobStorageError {
  readonly operation: BlobBackendOperation;
  readonly details: BlobBackendDetails;

  constructor(operation: BlobBackendOperation, details: BlobBackendDetails) {
    const reason =
      details.providerCode ??
      details.networkCode ??
      details.sdkErrorName ??
      'no answer';
    const facts = [
      details.httpStatus === null ? null : `HTTP ${String(details.httpStatus)}`,
      details.requestId === null ? null : `request ${details.requestId}`,
    ].filter((fact) => fact !== null);
    super(
      `S3 ${operation} failed: ${reason}${facts.length ? ` (${facts.join(', ')})` : ''}`,
    );
    this.operation = operation;
    this.details = details;
  }
}

/**
 * A read or write was given an abort signal, but its body is not a Node
 * stream, so stopping it part-way cannot be promised.
 */
export class BlobCancellationUnsupportedError extends BlobStorageError {
  constructor(message: string) {
    super(message);
  }
}

/** The store cannot start with these settings. */
export class BlobStoreConfigurationError extends BlobStorageError {
  readonly setting: string;

  constructor(setting: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.setting = setting;
  }
}

/** A value the caller passed in is malformed. */
export class BlobInvalidInputError extends BlobStorageError {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}
