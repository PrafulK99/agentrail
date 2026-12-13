import Anthropic from '@anthropic-ai/sdk';
import {
  accountRefusal,
  type AccountRefusal,
} from '@agentrail/simulation-tokens/provider-refusal';
import { z } from 'zod';

/**
 * What a failed Anthropic call said, read once for every adapter that calls
 * Anthropic. Each adapter builds its own error from it, so the message names
 * what that adapter was doing.
 */
export interface AnthropicFailure {
  /** A dropped connection, a timeout, a 408, a 429 or a 5xx (529 included). */
  readonly retriable: boolean;
  /**
   * What Anthropic answered, in its own words: the status, its error type and
   * its sentence ("Anthropic answered 400 invalid_request_error: Your credit
   * balance is too low ..."). Anthropic's sentence describes the account or
   * the request, never the request's content, so it is kept for the person
   * who reads the report.
   */
  readonly said: string;
  /** Anthropic's HTTP status, when it answered with one. */
  readonly status: number | null;
  /**
   * Anthropic's most specific name for the failure, without its sentence:
   * `error.details.error_code` when it gives one
   * (`enforced_spend_limit_reached`), else the error's type
   * (`rate_limit_error`).
   */
  readonly code: string | null;
  /** Anthropic's own id for the failed request, which its support can look up. */
  readonly requestId: string | null;
  /**
   * Anthropic refused the account itself -- no credit (a 400 saying the
   * credit balance is too low, a 402, the spend limit) -- by the rule the
   * credential gateway shares; absent for any other failure.
   */
  readonly accountRefusal: AccountRefusal | null;
  /** The SDK error, kept as the adapter error's cause. */
  readonly cause: unknown;
}

/**
 * The body Anthropic answers an error with: `{type, error: {type, message}}`,
 * and for a spend limit `error.details.error_code`.
 */
const errorBodySchema = z.object({
  error: z.object({
    type: z.string(),
    message: z.string(),
    details: z.object({ error_code: z.string().optional() }).optional(),
  }),
});

function retriableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Most specific first. A transport fault or a busy provider is worth asking
 * again; any other status describes this request or this account, and a
 * response that failed the schema is the answer itself: the same request gets
 * the same answer.
 *
 * Anything that is not from the SDK is rethrown untouched. A `TypeError` from
 * an adapter is a defect, and labelling it a provider failure would retry the
 * bug and hide it under the provider's name.
 */
export function readAnthropicFailure(error: unknown): AnthropicFailure {
  if (error instanceof Anthropic.APIConnectionError) {
    return {
      retriable: true,
      said: 'the request to Anthropic did not complete',
      status: null,
      code: null,
      requestId: null,
      accountRefusal: null,
      cause: error,
    };
  }
  if (error instanceof Anthropic.APIError) {
    // The SDK types a status it has no class for as `any`.
    const status: unknown = error.status;
    const known = typeof status === 'number';
    const body = errorBodySchema.safeParse(error.error);
    return {
      retriable: known && retriableStatus(status),
      said: body.success
        ? `Anthropic answered ${String(status)} ${body.data.error.type}: ${body.data.error.message}`
        : `Anthropic answered HTTP ${String(status)}`,
      status: known ? status : null,
      code: body.success
        ? (body.data.error.details?.error_code ?? body.data.error.type)
        : null,
      requestId: error.requestID ?? null,
      accountRefusal: known
        ? (accountRefusal({
            provider: 'anthropic',
            status,
            error: body.success ? body.data.error : undefined,
          }) ?? null)
        : null,
      cause: error,
    };
  }
  // `AnthropicError` is the base class, so this stays below `APIError`. What
  // reaches here is the SDK failing client-side, which for a parsed request
  // means the answer did not satisfy the schema.
  if (
    error instanceof z.ZodError ||
    error instanceof Anthropic.AnthropicError
  ) {
    return {
      retriable: false,
      said: "Anthropic's answer did not have the expected shape",
      status: null,
      code: null,
      requestId: null,
      accountRefusal: null,
      cause: error,
    };
  }
  throw error;
}

/**
 * A successful response with no answer: a refusal, or a truncation. Asking
 * again gives the same.
 */
export function noAnswer(response: {
  readonly stop_reason: string | null;
  readonly stop_details?: { readonly category?: string | null } | null;
}): string {
  return response.stop_reason === 'refusal'
    ? `the model declined to answer${response.stop_details?.category ? ` (${response.stop_details.category})` : ''}`
    : `no answer in the response (stop reason ${String(response.stop_reason)})`;
}
