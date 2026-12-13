export const EXTERNAL_AUTH_ERROR_KINDS = [
  'not_found',
  'invalid_request',
  'authentication_or_configuration',
  'conflict_or_invalid_state',
  'rate_limited',
  'retryable_server',
  'transport_before_send',
  'transport_outcome_unknown',
  'contract_mismatch',
  'invalid_signature',
] as const;

export type ExternalAuthErrorKind = (typeof EXTERNAL_AUTH_ERROR_KINDS)[number];

export class ExternalAuthAdapterError extends Error {
  override readonly name = 'ExternalAuthAdapterError';
  /** Which directory failed: WorkOS, or Core's own (`local`). */
  readonly provider: 'workos' | 'local';
  readonly transportFailure: string | null;

  /**
   * `providerRequestId` is WorkOS's own id for the failed request, which its
   * support can look up. Like `providerCode`, it is a short opaque identifier,
   * never provider data. `transportFailure` names how a request with no
   * answer failed -- Node's code (`ECONNRESET`) or the error's class -- and
   * holds no provider data either.
   */
  constructor(
    readonly kind: ExternalAuthErrorKind,
    readonly retryAfterMs: number | null = null,
    readonly providerCode: string | null = null,
    readonly providerRequestId: string | null = null,
    options?: ErrorOptions & {
      transportFailure?: string;
      provider?: 'local';
    },
  ) {
    const provider = options?.provider ?? 'workos';
    super(
      `Calling ${provider === 'local' ? 'the local identity directory' : 'WorkOS'} failed: ${kind.replaceAll('_', ' ')}`,
      options,
    );
    this.provider = provider;
    this.transportFailure = options?.transportFailure ?? null;
  }
}
