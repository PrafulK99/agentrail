import type { DatabaseExecutor } from '@agentrail/db';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createAgentAccountsCleanupService } from '../../src/modules/agent-accounts/cleanup-service.js';
import {
  insertActiveOrganizationGraph,
  organizationBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

const inbox = {
  addressOf: (id: string) =>
    `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
};

/** A user with this email and, when asked, an organization they created. */
async function account(
  db: DatabaseExecutor,
  email: string,
  input: {
    readonly createdAt?: Date;
    readonly withOrganization?: boolean;
  } = {},
) {
  const user = await userBuilder({ email }).insert(db);
  if (input.withOrganization === false) return { user, orgId: null };
  const organization = await organizationBuilder({ createdBy: user.id }).insert(
    db,
  );
  if (input.createdAt)
    await db
      .updateTable('organizations')
      .set({ created_at: input.createdAt })
      .where('id', '=', organization.id)
      .execute();
  return { user, orgId: organization.id };
}

async function statusOf(
  db: DatabaseExecutor,
  table: 'users' | 'organizations',
  id: string,
) {
  const row = await db
    .selectFrom(table)
    .select('status')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return row.status;
}

describe('the daily clean-up of our agents’ accounts', () => {
  // 2026-11-30: our agent's accounts on Agentrail made 56 organizations in
  // an hour. Fails if someone matches any address on the mail domain (a
  // customer's own), drops the check that the id is one of ours, suspends
  // the oldest organization it keeps, misses an agent user who made no
  // organization, or makes a second run change anything.
  it('suspends every agent organization but the oldest, and touches nobody else', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      // Our own workspaces, whose ids our agents' addresses name.
      const home = await insertActiveOrganizationGraph(db);
      const ids = [home.workspace.id];
      for (let index = 0; index < 2; index += 1) {
        const graph = await insertActiveOrganizationGraph(db);
        ids.push(graph.workspace.id);
      }
      const [first, second, third] = ids as [string, string, string];

      const oldest = await account(db, inbox.addressOf(first), {
        createdAt: new Date('2026-11-23T08:05:00Z'),
      });
      const newer = await account(db, inbox.addressOf(second), {
        createdAt: new Date('2026-11-30T06:26:00Z'),
      });
      const noOrganization = await account(db, inbox.addressOf(third), {
        withOrganization: false,
      });
      const customerOnAgentMail = await account(db, 'someone+abc@agentmail.to');
      const notOurId = await account(db, inbox.addressOf(randomUUID()));
      const customer = await account(db, 'ops@example.com');

      const service = createAgentAccountsCleanupService({
        database: db,
        inbox,
        now: () => new Date('2026-12-01T03:00:00Z'),
      });
      expect(await service.run()).toEqual({
        suspendedOrganizations: 1,
        disabledUsers: 2,
      });

      expect(await statusOf(db, 'organizations', newer.orgId!)).toBe(
        'disabled',
      );
      expect(await statusOf(db, 'users', newer.user.id)).toBe('disabled');
      expect(await statusOf(db, 'users', noOrganization.user.id)).toBe(
        'disabled',
      );
      expect(await statusOf(db, 'organizations', oldest.orgId!)).toBe('active');
      expect(await statusOf(db, 'users', oldest.user.id)).toBe('active');
      for (const untouched of [customerOnAgentMail, notOurId, customer]) {
        expect(await statusOf(db, 'users', untouched.user.id)).toBe('active');
        expect(await statusOf(db, 'organizations', untouched.orgId!)).toBe(
          'active',
        );
      }

      expect(await service.run()).toEqual({
        suspendedOrganizations: 0,
        disabledUsers: 0,
      });
    });
  }, 120_000);
});
