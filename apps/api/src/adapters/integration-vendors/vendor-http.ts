import { createHmac, timingSafeEqual } from 'node:crypto';

import type { IntegrationProvider } from '@agentrail/db';
import type { z } from 'zod';

import {
  IntegrationCheckRejectedError,
  IntegrationCheckUnavailableError,
  IntegrationConnectRejectedError,
  IntegrationConnectUnavailableError,
  IntegrationPostRejectedError,
  IntegrationPostUnavailableError,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
  IntegrationRemoveRejectedError,
  IntegrationRemoveUnavailableError,
} from '../../ports/integration-vendor.js';

/** What the request was for: it names the error class a failure becomes. */
export type VendorOperation = 'connect' | 'remove' | 'check' | 'read' | 'post';

const VENDOR_NAMES: Record<IntegrationProvider, string> = {
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
};

export function vendorName(provider: IntegrationProvider): string {
  return VENDOR_NAMES[provider];
}

export interface VendorRequestContext {
  readonly provider: IntegrationProvider;
  readonly operation: VendorOperation;
  /** What we were doing, in the feature's words: "Exchanging the Slack connect code". */
  readonly doing: string;
  readonly timeoutMs: number;
}

/**
 * One call to a vendor, bounded by the timeout. A call that never completes
 * is worth trying again; the caller reads the answer it gets.
 */
export async function vendorFetch(
  context: VendorRequestContext,
  url: URL | string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(context.timeoutMs),
    });
  } catch (error) {
    throw unavailable(
      context,
      `${context.doing} failed: the request to ${vendorName(context.provider)} did not complete`,
      { cause: error },
    );
  }
}

/**
 * The answer's body. A connection that drops or times out while it is read is
 * the vendor's answer not arriving, worth another attempt, like a call that
 * never completed.
 */
export async function readVendorBody(
  context: VendorRequestContext,
  response: Response,
): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw unavailable(
      context,
      `${context.doing} failed: ${vendorName(context.provider)}'s answer did not arrive whole`,
      { status: response.status, cause: error },
    );
  }
}

/** The header each vendor names its request by, for its support to find it. */
const REQUEST_ID_HEADERS: Record<IntegrationProvider, string | undefined> = {
  github: 'x-github-request-id',
  slack: 'x-slack-req-id',
  // Linear documents no request-id header.
  linear: undefined,
};

/**
 * A vendor's answer that is not one the caller handles by name. 429 and 5xx
 * are the vendor busy or broken, worth another attempt; anything else would
 * fail the same way again. `said` is the vendor's own error code or message:
 * none of these three repeat what we sent, so their words are kept, with the
 * vendor's request id.
 */
export function vendorFailure(
  context: VendorRequestContext,
  response: Response,
  said: string | undefined,
  status: number = response.status,
): Error {
  const message = failureMessage(context, response, status, said);
  return status === 429 || status >= 500
    ? unavailable(context, message, { status })
    : rejected(context, message, { status });
}

/**
 * The vendor's body, in the shape the caller reads. A body in any other shape
 * is the vendor answering something we do not understand: the operation's
 * own rejection, with the parse failure as its cause.
 */
export function parseVendorAnswer<T>(
  context: VendorRequestContext,
  response: Response,
  schema: z.ZodType<T>,
  body: unknown,
): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw rejected(
    context,
    failureMessage(context, response, response.status, 'an unexpected body'),
    { status: response.status, cause: parsed.error },
  );
}

function failureMessage(
  context: VendorRequestContext,
  response: Response,
  status: number,
  said: string | undefined,
): string {
  const header = REQUEST_ID_HEADERS[context.provider];
  const requestId = header === undefined ? null : response.headers.get(header);
  return `${context.doing} failed: ${vendorName(context.provider)} answered ${String(status)}${said ? ` ${said}` : ''}${requestId ? ` (request ${requestId})` : ''}`;
}

function unavailable(
  context: VendorRequestContext,
  message: string,
  options: { status?: number; cause?: unknown },
): Error {
  switch (context.operation) {
    case 'connect':
      return new IntegrationConnectUnavailableError(
        context.provider,
        message,
        options,
      );
    case 'remove':
      return new IntegrationRemoveUnavailableError(
        context.provider,
        message,
        options,
      );
    case 'check':
      return new IntegrationCheckUnavailableError(
        context.provider,
        message,
        options,
      );
    case 'read':
      return new IntegrationReadUnavailableError(
        context.provider,
        message,
        options,
      );
    case 'post':
      return new IntegrationPostUnavailableError(
        context.provider,
        message,
        options,
      );
  }
}

function rejected(
  context: VendorRequestContext,
  message: string,
  options: { status?: number; cause?: unknown },
): Error {
  switch (context.operation) {
    case 'connect':
      return new IntegrationConnectRejectedError(
        context.provider,
        message,
        options,
      );
    case 'remove':
      return new IntegrationRemoveRejectedError(
        context.provider,
        message,
        options,
      );
    case 'check':
      return new IntegrationCheckRejectedError(
        context.provider,
        message,
        options,
      );
    case 'read':
      return new IntegrationReadRejectedError(
        context.provider,
        message,
        options,
      );
    case 'post':
      return new IntegrationPostRejectedError(
        context.provider,
        message,
        options,
      );
  }
}

/** HMAC-SHA256 of `data`, compared with the hex digest the vendor sent, in constant time. */
export function hmacHexMatches(
  secret: string,
  data: string | Buffer,
  sentHex: string,
): boolean {
  if (!/^[0-9a-f]{64}$/u.test(sentHex)) return false;
  return timingSafeEqual(
    Buffer.from(sentHex, 'hex'),
    createHmac('sha256', secret).update(data).digest(),
  );
}

export function headerValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** A body the signature already proved is the vendor's, so it is JSON. */
export function parseVendorJson(body: Buffer | string): unknown {
  try {
    return JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
