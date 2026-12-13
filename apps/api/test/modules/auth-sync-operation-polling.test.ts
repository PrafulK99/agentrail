import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import type { AccessContextService } from '../../src/access/access-context-service.js';
import { AuthorizationError, NotFoundError } from '../../src/errors/index.js';
import type { AuthSyncOperationLifecycle } from '../../src/modules/auth-sync-operations/operation-lifecycle.js';
import { createAuthSyncOperationPollingService } from '../../src/modules/auth-sync-operations/service.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';

const principal = {
  mode: 'direct_user',
  caller: { type: 'user', externalAuthUserId: 'user_polling_test' },
  authority: { externalAuthUserId: 'user_polling_test' },
  externalAuthSessionId: 'session_polling_test',
  tokenId: 'token_polling_test',
  issuedAt: new Date('2026-10-06T00:00:00.000Z'),
  expiresAt: new Date('2026-10-06T01:00:00.000Z'),
} satisfies AuthenticatedPrincipal;

function pollingWhereAccessFails(failure: Error) {
  return createAuthSyncOperationPollingService({
    database: {} as DatabaseRuntime['db'],
    accessContext: {
      requireIdentity: () => Promise.reject(failure),
    } as unknown as AccessContextService,
    operationLifecycle: {
      findById: () => Promise.resolve({ id: 'operation-polling-test' }),
    } as unknown as AuthSyncOperationLifecycle,
  });
}

// An operation the caller may not see is answered as one that does not exist,
// so the answer never says whether it does. A failure to check is not a
// refusal: it stays the failure it is, and is reported as one.
describe('polling an auth-sync operation', () => {
  it('answers a caller access refuses as not found', async () => {
    const polling = pollingWhereAccessFails(
      new AuthorizationError('Only an Admin can do this.'),
    );

    await expect(
      polling.get(principal, 'operation-polling-test'),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lets a database failure through as itself', async () => {
    const outage = new Error('the database did not answer');
    const polling = pollingWhereAccessFails(outage);

    await expect(polling.get(principal, 'operation-polling-test')).rejects.toBe(
      outage,
    );
  });
});
