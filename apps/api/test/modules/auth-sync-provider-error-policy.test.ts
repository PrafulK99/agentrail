import { describe, expect, it } from 'vitest';

import { classifyExternalAuthMutationError } from '../../src/modules/auth-sync-operations/provider-error-policy.js';
import { ExternalAuthAdapterError } from '../../src/ports/external-auth-error.js';

describe('external-auth command classification', () => {
  it.each([
    ['invalid_request', 'terminal', 'EXTERNAL_AUTH_INVALID_REQUEST'],
    [
      'authentication_or_configuration',
      'terminal',
      'EXTERNAL_AUTH_CONFIGURATION_ERROR',
    ],
    ['invalid_signature', 'terminal', 'EXTERNAL_AUTH_CONFIGURATION_ERROR'],
    [
      'transport_before_send',
      'retry_without_send',
      'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
    ],
    ['not_found', 'reconcile', 'EXTERNAL_AUTH_NOT_FOUND'],
    ['conflict_or_invalid_state', 'reconcile', 'EXTERNAL_AUTH_STATE_CONFLICT'],
    ['contract_mismatch', 'reconcile', 'EXTERNAL_AUTH_CONTRACT_MISMATCH'],
    ['rate_limited', 'outcome_unknown', 'EXTERNAL_AUTH_RATE_LIMITED'],
    ['retryable_server', 'outcome_unknown', 'EXTERNAL_AUTH_RETRYABLE_SERVER'],
    [
      'transport_outcome_unknown',
      'outcome_unknown',
      'EXTERNAL_AUTH_OUTCOME_UNKNOWN',
    ],
  ] as const)(
    'classifies %s as %s with a safe durable error code',
    (kind, type, errorCode) => {
      expect(
        classifyExternalAuthMutationError(
          new ExternalAuthAdapterError(kind, 120_000),
          { retryAfterMs: 60_000 },
        ),
      ).toMatchObject({ type, errorCode, retryAfterMs: 120_000 });
    },
  );
});
