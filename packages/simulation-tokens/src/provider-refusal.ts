/**
 * PURE: a model provider's error -> whether it refused the account itself
 * (no credit, no quota), which only we can fix and no wait or retry clears.
 * One rule for every service that calls a provider: the credential gateway
 * forwards such a refusal at once instead of waiting it out
 * (`agentrail/apps/credential-gateway/src/forwarding/provider-refusal.ts`), and the
 * API's model adapters mark it on `ModelProviderError`, so a job stops on it
 * instead of treating it as one failed question.
 *
 * The rules are each provider's own documentation of its errors:
 *
 * - Anthropic (and DeepSeek's Anthropic-compatible API): 402
 *   `billing_error`; a 429 whose `error.details.error_code` is
 *   `enforced_spend_limit_reached`; and a 400 whose message says the credit
 *   balance is too low or the usage limit is reached (measured 2026-11-13:
 *   `invalid_request_error`, "Your credit balance is too low to access the
 *   Anthropic API..."). DeepSeek: 402 "insufficient balance".
 * - OpenAI and Azure OpenAI's v1 API: the codes `insufficient_quota` and
 *   `credit_balance_exhausted` are a quota.
 * - Google's Gemini API: a 429 `RESOURCE_EXHAUSTED` that violates a per-day
 *   quota (`QuotaFailure`, a `quotaId` naming `PerDay`) is a quota no wait
 *   inside a run clears.
 * - Meta: 402.
 */

/** Why a provider refused a call. */
export type RefusalReason = 'rate_limit' | 'overload' | 'credit' | 'quota';

/** A refusal of the account itself: no credit, or no quota. */
export type AccountRefusal = Extract<RefusalReason, 'credit' | 'quota'>;

/** The providers whose documentation gives 402 as an empty balance. */
export const PAYMENT_REQUIRED: ReadonlySet<string> = new Set([
  'anthropic',
  'deepseek',
  'google',
  'meta',
]);

/** The names providers give a refusal, in an error's type or code. */
const NAMED: Readonly<Record<string, RefusalReason>> = {
  rate_limit_error: 'rate_limit',
  rate_limit_exceeded: 'rate_limit',
  too_many_requests: 'rate_limit',
  overloaded_error: 'overload',
  server_is_overloaded: 'overload',
  billing_error: 'credit',
  enforced_spend_limit_reached: 'credit',
  insufficient_quota: 'quota',
  credit_balance_exhausted: 'quota',
  quota_exceeded: 'quota',
};

/** Anthropic's 400s that are an empty balance or a reached usage limit. */
const ANTHROPIC_CREDIT_MESSAGE =
  /credit balance is too low|reached your specified API usage limits/i;

/**
 * Whether the provider refused the account, from its status and the
 * `error` object of its answer's body (every provider here puts its error
 * under `error`): the reason, or undefined for any other answer.
 */
export function accountRefusal(input: {
  readonly provider: string;
  readonly status: number;
  /** The body's `error`, as parsed; anything else names nothing. */
  readonly error: unknown;
}): AccountRefusal | undefined {
  const { provider, status } = input;
  const error = isRecord(input.error) ? input.error : {};
  const named = reasonNamedIn(error);
  if (named === 'credit' || named === 'quota') return named;
  if (status === 402 && PAYMENT_REQUIRED.has(provider)) return 'credit';
  if (
    status === 400 &&
    provider === 'anthropic' &&
    typeof error.message === 'string' &&
    ANTHROPIC_CREDIT_MESSAGE.test(error.message)
  )
    return 'credit';
  if (provider === 'google' && status === 429 && isDailyQuota(error))
    return 'quota';
  return undefined;
}

/**
 * The refusal an error names, the most specific name first: Anthropic's spend
 * limit is a `rate_limit_error` whose details say it is a spend limit.
 */
export function reasonNamedIn(error: unknown): RefusalReason | undefined {
  if (!isRecord(error)) return undefined;
  const details = isRecord(error.details) ? error.details : {};
  for (const name of [details.error_code, error.code, error.type]) {
    if (typeof name === 'string' && Object.hasOwn(NAMED, name)) {
      return NAMED[name];
    }
  }
  return undefined;
}

/** Gemini: a violated quota whose id says it is counted per day. */
export function isDailyQuota(error: Record<string, unknown>): boolean {
  const details = Array.isArray(error.details) ? error.details : [];
  return details.some(
    (detail) =>
      isRecord(detail) &&
      Array.isArray(detail.violations) &&
      detail.violations.some(
        (violation) =>
          isRecord(violation) &&
          typeof violation.quotaId === 'string' &&
          violation.quotaId.includes('PerDay'),
      ),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
