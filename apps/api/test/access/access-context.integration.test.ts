import { sql } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { shareLiveWorkspaceRow } from '../../src/access/access-context-repository.js';
import { accessContextService } from '../../src/access/access-context-service.js';
import { NotFoundError } from '../../src/errors/index.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';

const TOKEN_TIMES = {
  issuedAt: new Date('2026-08-15T00:00:00.000Z'),
  expiresAt: new Date('2026-08-15T02:00:00.000Z'),
};

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId?: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthSessionId: 'session-test',
    tokenId: 'token-test',
    ...(input.externalAuthOrgId === undefined
      ? {}
      : { externalAuthOrgId: input.externalAuthOrgId }),
    ...TOKEN_TIMES,
  };
}

function requiredExternalOrgId(value: string | null): string {
  if (value === null) throw new Error('Expected an external organization ID');
  return value;
}

describe('access context', () => {
  it('returns the same not-found result for deleted and cross-organization workspaces', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const current = await insertActiveOrganizationGraph(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const deleted = await workspaceBuilder({
        orgId: current.organization.id,
        createdBy: current.user.id,
        deletedBy: current.user.id,
        deletedAt: new Date('2026-08-15T00:30:00.000Z'),
      }).insert(runtime.db);
      const organization = await accessContextService.requireOrganization(
        runtime.db,
        principal({
          externalAuthUserId: current.user.external_auth_id,
          externalAuthOrgId: requiredExternalOrgId(
            current.organization.external_auth_id,
          ),
        }),
      );

      await expect(
        accessContextService.requireWorkspace(
          runtime.db,
          organization,
          other.workspace.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        accessContextService.requireWorkspace(
          runtime.db,
          organization,
          deleted.id,
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  }, 120_000);

  // Fails if someone takes the workspace guard `for update` again: an insert
  // naming the workspace then waits on it, as Buildrunner's did while its
  // simulations ran (18 Nov 2026). And fails if
  // someone drops the lock: a deletion then goes through under a write.
  it('lets an insert naming the workspace through while it is held, and holds off its deletion', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const held = await runtime.db.startTransaction().execute();
        try {
          expect(await shareLiveWorkspaceRow(held, scope)).toBeDefined();

          await runtime.db.transaction().execute(async (tx) => {
            await sql`set local lock_timeout = '1s'`.execute(tx);
            await tx
              .insertInto('topics')
              .values({
                org_id: scope.orgId,
                workspace_id: scope.workspaceId,
                name: 'Billing',
                created_by: graph.user.id,
              })
              .execute();
          });

          await expect(
            runtime.db.transaction().execute(async (tx) => {
              await sql`set local lock_timeout = '1s'`.execute(tx);
              await tx
                .updateTable('workspaces')
                .set({ deleted_at: new Date(), deleted_by: graph.user.id })
                .where('org_id', '=', scope.orgId)
                .where('id', '=', scope.workspaceId)
                .execute();
            }),
          ).rejects.toMatchObject({ code: '55P03' });
        } finally {
          await held.rollback().execute();
        }
      },
      { maxConnections: 2 },
    );
  }, 120_000);

  // Fails if requireOrganizationForMutation takes FOR UPDATE on the org/user/membership
  // rows again, which serializes concurrent mutations and causes 55P03 lock timeouts
  // against both other mutations and shareLiveWorkspaceRow background jobs.
  it('allows concurrent requireOrganizationForMutation transactions without row lock contention', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const caller = principal({
          externalAuthUserId: graph.user.external_auth_id,
          externalAuthOrgId: requiredExternalOrgId(
            graph.organization.external_auth_id,
          ),
        });
        const first = await runtime.db.startTransaction().execute();
        try {
          await accessContextService.requireOrganizationForMutation(
            first,
            caller,
            graph.organization.id,
          );
          await runtime.db.transaction().execute(async (second) => {
            await sql`set local lock_timeout = '500ms'`.execute(second);
            const access =
              await accessContextService.requireOrganizationForMutation(
                second,
                caller,
                graph.organization.id,
              );
            expect(access.orgId).toBe(graph.organization.id);
          });
        } finally {
          await first.rollback().execute();
        }
      },
      { maxConnections: 2 },
    );
  }, 120_000);
});
