import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import { brandVaultVersionResponseSchema } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';
import { NotFoundError } from '../../src/errors/index.js';
import { insertVersion } from '../../src/modules/brand-vaults/repository.js';
import { createBrandVaultService } from '../../src/modules/brand-vaults/service.js';
import {
  createSnapshotReader,
  versionKey,
  writeBlobOnce,
} from '../../src/modules/brand-vaults/snapshot-reader.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import {
  mailerSnapshot,
  MAILER_VERSION,
  MAILER_FACT,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

const OTHER_VERSION = '0194a1d8-2b3c-7d4e-8f50-000000000501';

describe('Brand Vault immutable version', () => {
  it('reads the requested historical facts and refuses a version from another workspace before reading its bytes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });
      if (graph.organization.external_auth_id === null)
        throw new Error('Expected an external organization.');
      const context = await accessContextService.requireOrganization(
        runtime.db,
        {
          mode: 'direct_user',
          caller: {
            type: 'user',
            externalAuthUserId: graph.user.external_auth_id,
          },
          authority: { externalAuthUserId: graph.user.external_auth_id },
          externalAuthOrgId: graph.organization.external_auth_id,
          externalAuthSessionId: 'session-brand-version',
          tokenId: 'token-brand-version',
          issuedAt: new Date('2026-11-05T00:00:00Z'),
          expiresAt: new Date('2026-11-05T01:00:00Z'),
        },
      );
      const other = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await insertVersion(runtime.db, {
        ...scope,
        versionId: MAILER_VERSION,
        now: new Date(),
      });
      await insertVersion(runtime.db, {
        orgId: scope.orgId,
        workspaceId: other.id,
        versionId: OTHER_VERSION,
        now: new Date(),
      });
      const root = await mkdtemp(join(tmpdir(), 'brand-version-'));
      try {
        const store = await createBlobStore({
          backend: 'filesystem',
          profileId: storageProfileId('readiness'),
          rootDirectory: root,
        });
        const snapshot = {
          ...mailerSnapshot(),
          workspaceId: scope.workspaceId,
        };
        await writeBlobOnce(store, {
          key: versionKey(scope.workspaceId, MAILER_VERSION),
          body: Buffer.from(JSON.stringify(snapshot)),
          mediaType: 'application/json',
        });
        const service = createBrandVaultService({
          database: runtime.db,
          snapshots: createSnapshotReader({ database: runtime.db, store }),
          research: {
            publish: () =>
              Promise.reject(new Error('A read must not request research.')),
          },
          reportFailure: (error) => {
            throw error;
          },
        });
        const result = brandVaultVersionResponseSchema.parse(
          await service.version(context, {
            workspaceId: scope.workspaceId,
            versionId: MAILER_VERSION,
          }),
        );
        expect(result.versionId).toBe(MAILER_VERSION);
        expect(
          result.entities.find((entity) => entity.kind === 'product'),
        ).toMatchObject({ name: 'Mailer' });
        expect(
          result.entities.flatMap((entity) => entity.facts),
        ).toContainEqual(
          expect.objectContaining({
            attribute: 'registry_package',
            value: { registry: 'npm', package: 'mailer', role: 'library' },
          }),
        );
        expect(
          result.entities.find((entity) => entity.name === 'Postmark')?.facts,
        ).toContainEqual({
          id: MAILER_FACT.postmarkCompetes,
          attribute: 'competes_with',
          value: { why: 'Another email API for transactional email' },
        });
        expect(result.entities.every((entity) => !('key' in entity))).toBe(
          true,
        );
        // No live entities or facts were inserted: reading the current vault
        // would lose the requested historical values entirely.
        expect(
          (await service.get(context, scope.workspaceId)).entities,
        ).toEqual([]);
        await expect(
          service.version(context, {
            workspaceId: scope.workspaceId,
            versionId: OTHER_VERSION,
          }),
        ).rejects.toBeInstanceOf(NotFoundError);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
});
