import { describe, expect, it } from 'vitest';

import { createAuthTenancySupportService } from '../../src/modules/auth-sync-operations/support-service.js';
import { SupportCommandError } from '../../src/modules/auth-sync-operations/support-context.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  membershipBuilder,
  organizationBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * The disable-user plan/apply rules -- a plan writes nothing, a stale plan is
 * refused, an identical replay has no second effect -- are proven through the
 * CLI in test/cli/auth-tenancy-recovery.integration.test.ts, which drives this
 * same service. What stays here is a precondition that suite does not reach.
 */

const TICKET = 'OPS-1';
const REASON = 'account_compromise';

function supportService(
  database: Parameters<typeof userBuilder>[0] extends never
    ? never
    : Parameters<typeof createAuthTenancySupportService>[0]['database'],
) {
  return createAuthTenancySupportService({
    database,
    externalAuth: createExternalAuthStub(),
    now: () => new Date('2026-08-16T00:00:00.000Z'),
  });
}

async function activeAdmin(database: Parameters<typeof supportService>[0]) {
  const user = await userBuilder({
    externalAuthId: `external-user-${Math.random().toString(36).slice(2, 10)}`,
  }).insert(database);
  const organization = await organizationBuilder({
    createdBy: user.id,
    externalAuthId: `external-org-${Math.random().toString(36).slice(2, 10)}`,
  }).insert(database);
  await membershipBuilder({
    orgId: organization.id,
    userId: user.id,
    role: 'admin',
    status: 'active',
  }).insert(database);
  return { user, organization };
}

describe('reconcile-disabled-identity support command', () => {
  it('refuses an identity that is not disabled', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { user } = await activeAdmin(runtime.db);
      const service = supportService(runtime.db);

      await expect(
        service.planReconcileDisabledIdentity({
          action: 'reconcile-disabled-identity',
          resourceId: user.id,
          expectedUpdatedAt: user.updated_at,
          ticketRef: TICKET,
          reasonCode: REASON,
        }),
      ).rejects.toBeInstanceOf(SupportCommandError);
    });
  }, 60_000);
});
