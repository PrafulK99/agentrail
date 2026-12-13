import {
  ExternalAuthAdapterError,
  type ExternalAuthErrorKind,
} from '../../ports/external-auth-error.js';

export type ExternalAuthMutationDisposition =
  | {
      readonly type: 'terminal';
      readonly errorCode:
        'EXTERNAL_AUTH_INVALID_REQUEST' | 'EXTERNAL_AUTH_CONFIGURATION_ERROR';
      readonly retryAfterMs: number;
    }
  | {
      readonly type: 'retry_without_send';
      readonly errorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND';
      readonly retryAfterMs: number;
    }
  | {
      readonly type: 'reconcile';
      readonly errorCode:
        | 'EXTERNAL_AUTH_NOT_FOUND'
        | 'EXTERNAL_AUTH_STATE_CONFLICT'
        | 'EXTERNAL_AUTH_CONTRACT_MISMATCH';
      readonly retryAfterMs: number;
    }
  | {
      readonly type: 'outcome_unknown';
      readonly errorCode:
        | 'EXTERNAL_AUTH_RATE_LIMITED'
        | 'EXTERNAL_AUTH_RETRYABLE_SERVER'
        | 'EXTERNAL_AUTH_OUTCOME_UNKNOWN';
      readonly retryAfterMs: number;
    };

const DISPOSITIONS: Readonly<
  Record<
    ExternalAuthErrorKind,
    Omit<ExternalAuthMutationDisposition, 'retryAfterMs'>
  >
> = {
  invalid_request: {
    type: 'terminal',
    errorCode: 'EXTERNAL_AUTH_INVALID_REQUEST',
  },
  authentication_or_configuration: {
    type: 'terminal',
    errorCode: 'EXTERNAL_AUTH_CONFIGURATION_ERROR',
  },
  invalid_signature: {
    type: 'terminal',
    errorCode: 'EXTERNAL_AUTH_CONFIGURATION_ERROR',
  },
  transport_before_send: {
    type: 'retry_without_send',
    errorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
  },
  not_found: { type: 'reconcile', errorCode: 'EXTERNAL_AUTH_NOT_FOUND' },
  conflict_or_invalid_state: {
    type: 'reconcile',
    errorCode: 'EXTERNAL_AUTH_STATE_CONFLICT',
  },
  contract_mismatch: {
    type: 'reconcile',
    errorCode: 'EXTERNAL_AUTH_CONTRACT_MISMATCH',
  },
  rate_limited: {
    type: 'outcome_unknown',
    errorCode: 'EXTERNAL_AUTH_RATE_LIMITED',
  },
  retryable_server: {
    type: 'outcome_unknown',
    errorCode: 'EXTERNAL_AUTH_RETRYABLE_SERVER',
  },
  transport_outcome_unknown: {
    type: 'outcome_unknown',
    errorCode: 'EXTERNAL_AUTH_OUTCOME_UNKNOWN',
  },
};

export function classifyExternalAuthMutationError(
  error: ExternalAuthAdapterError,
  defaults: { readonly retryAfterMs: number },
): ExternalAuthMutationDisposition {
  return {
    ...DISPOSITIONS[error.kind],
    retryAfterMs: Math.max(defaults.retryAfterMs, error.retryAfterMs ?? 0),
  } as ExternalAuthMutationDisposition;
}
