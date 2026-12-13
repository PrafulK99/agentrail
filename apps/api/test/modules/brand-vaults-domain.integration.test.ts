import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import { ConflictError, ValidationError } from '../../src/errors/index.js';
import {
  ensureEntities,
  insertPersonFact,
} from '../../src/modules/brand-vaults/repository.js';
import { brandVaultRoutes } from '../../src/modules/brand-vaults/routes.js';
import { entityIdentity } from '../../src/modules/brand-vaults/research/candidate.js';
import { createBrandVaultService } from '../../src/modules/brand-vaults/service.js';
import { createNoopTelemetry } from '../../src/observability/reporter.js';
import { authenticationPlugin } from '../../src/plugins/authentication.js';
import { databasePlugin } from '../../src/plugins/database.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// Fails if an Admin's website correction updates the competitor's key in
// place, drops its facts, leaves the previous website listed, or takes a
// website another competitor already uses.
describe('Brand Vault competitor website', () => {
  it('moves the competitor onto the corrected domain and can move it back', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      if (graph.organization.external_auth_id === null)
        throw new Error('Expected an external organization.');
      const admin = accessContextService.requireAdmin(
        await accessContextService.requireOrganization(runtime.db, {
          mode: 'direct_user',
          caller: {
            type: 'user',
            externalAuthUserId: graph.user.external_auth_id,
          },
          authority: { externalAuthUserId: graph.user.external_auth_id },
          externalAuthOrgId: graph.organization.external_auth_id,
          externalAuthSessionId: 'brand-vault-domain',
          tokenId: 'brand-vault-domain',
          issuedAt: new Date('2026-11-19T00:00:00Z'),
          expiresAt: new Date('2026-11-19T01:00:00Z'),
        }),
      );
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const now = new Date('2026-11-19T00:00:00Z');
      const ids = await ensureEntities(runtime.db, {
        ...scope,
        now,
        entities: [
          { kind: 'competitor', key: 'dockyard-dev.test' },
          { kind: 'product', key: 'mailer' },
        ],
      });
      const competitorId = ids.get(
        entityIdentity({ kind: 'competitor', key: 'dockyard-dev.test' }),
      );
      const productId = ids.get(
        entityIdentity({ kind: 'product', key: 'mailer' }),
      );
      if (!competitorId || !productId)
        throw new Error('Entities were not stored.');
      const person = {
        ...scope,
        userId: graph.user.id,
        now,
      };
      await insertPersonFact(runtime.db, {
        ...person,
        entityId: competitorId,
        attribute: 'name',
        value: { text: 'Dockyard' },
        linkedEntityId: null,
      });
      await insertPersonFact(runtime.db, {
        ...person,
        entityId: productId,
        attribute: 'competes_with',
        value: { why: 'Faster builds' },
        linkedEntityId: competitorId,
      });
      const requested: unknown[] = [];
      const vault = createBrandVaultService({
        database: runtime.db,
        snapshots: undefined,
        research: {
          publish: (event) => {
            requested.push(event);
            return Promise.resolve();
          },
        },
        reportFailure: (error) => {
          throw error;
        },
      });
      const params = {
        workspaceId: scope.workspaceId,
        entityId: competitorId,
      };

      await expect(
        vault.changeCompetitorDomain(admin, params, {
          domain: 'https://www.dockyard-dev.test/pricing',
        }),
      ).resolves.toEqual({ id: competitorId, domain: 'dockyard-dev.test' });
      await expect(
        vault.changeCompetitorDomain(admin, params, {
          domain: 'not a website',
        }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(requested).toHaveLength(0);

      const moved = await vault.changeCompetitorDomain(admin, params, {
        domain: 'https://www.dockyard-com.test/pricing',
      });
      expect(moved.domain).toBe('dockyard-com.test');
      expect(moved.id).not.toBe(competitorId);
      const page = await vault.get(admin, scope.workspaceId);
      expect(
        page.entities
          .filter((entity) => entity.kind === 'competitor')
          .map((entity) => ({ id: entity.id, domain: entity.domain })),
      ).toEqual([{ id: moved.id, domain: 'dockyard-com.test' }]);
      expect(
        page.entities
          .find((entity) => entity.id === moved.id)
          ?.facts.find((fact) => fact.attribute === 'name')?.value,
      ).toEqual({ text: 'Dockyard' });
      expect(
        page.entities
          .find((entity) => entity.id === productId)
          ?.facts.find((fact) => fact.attribute === 'competes_with')
          ?.linkedEntityId,
      ).toBe(moved.id);
      const keys = await runtime.db
        .selectFrom('brand_entities')
        .select(['id', 'key'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('kind', '=', 'competitor')
        .orderBy('key')
        .execute();
      expect(keys).toEqual([
        { id: moved.id, key: 'dockyard-com.test' },
        { id: competitorId, key: 'dockyard-dev.test' },
      ]);

      const taken = await ensureEntities(runtime.db, {
        ...scope,
        now,
        entities: [{ kind: 'competitor', key: 'postbox.test' }],
      });
      const postboxId = taken.get(
        entityIdentity({ kind: 'competitor', key: 'postbox.test' }),
      );
      if (!postboxId) throw new Error('Postbox was not stored.');
      await insertPersonFact(runtime.db, {
        ...person,
        entityId: postboxId,
        attribute: 'name',
        value: { text: 'PostBox' },
        linkedEntityId: null,
      });
      await expect(
        vault.changeCompetitorDomain(
          admin,
          { workspaceId: scope.workspaceId, entityId: moved.id },
          { domain: 'postbox.test' },
        ),
      ).rejects.toBeInstanceOf(ConflictError);

      const returned = await vault.changeCompetitorDomain(
        admin,
        { workspaceId: scope.workspaceId, entityId: moved.id },
        { domain: 'dockyard-dev.test' },
      );
      expect(returned).toEqual({
        id: competitorId,
        domain: 'dockyard-dev.test',
      });
      const after = await vault.get(admin, scope.workspaceId);
      expect(
        after.entities
          .filter((entity) => entity.kind === 'competitor')
          .map((entity) => ({ id: entity.id, domain: entity.domain }))
          .sort((a, b) => (a.domain ?? '').localeCompare(b.domain ?? '')),
      ).toEqual([
        { id: competitorId, domain: 'dockyard-dev.test' },
        { id: postboxId, domain: 'postbox.test' },
      ]);
      expect(
        after.entities
          .find((entity) => entity.id === productId)
          ?.facts.find((fact) => fact.attribute === 'competes_with')
          ?.linkedEntityId,
      ).toBe(competitorId);
      expect(requested).toHaveLength(2);
    });
  });

  // Fails if addFact accepts a belongs_to fact without a linked entity, with
  // a non-owner target, or linking a non-surface entity to a competitor.
  it('validates belongs_to linked entity presence and target kind', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      if (graph.organization.external_auth_id === null)
        throw new Error('Expected an external organization.');
      const admin = accessContextService.requireAdmin(
        await accessContextService.requireOrganization(runtime.db, {
          mode: 'direct_user',
          caller: {
            type: 'user',
            externalAuthUserId: graph.user.external_auth_id,
          },
          authority: { externalAuthUserId: graph.user.external_auth_id },
          externalAuthOrgId: graph.organization.external_auth_id,
          externalAuthSessionId: 'brand-vault-links',
          tokenId: 'brand-vault-links',
          issuedAt: new Date('2026-11-19T00:00:00Z'),
          expiresAt: new Date('2026-11-19T01:00:00Z'),
        }),
      );
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const now = new Date('2026-11-19T00:00:00Z');
      const ids = await ensureEntities(runtime.db, {
        ...scope,
        now,
        entities: [
          { kind: 'product', key: 'mailer' },
          { kind: 'competitor', key: 'postmarkapp.test' },
          { kind: 'website', key: 'postmarkapp.test' },
          { kind: 'capability', key: 'send-email' },
          { kind: 'capability', key: 'batch-email' },
        ],
      });
      const productId = ids.get(
        entityIdentity({ kind: 'product', key: 'mailer' }),
      );
      const competitorId = ids.get(
        entityIdentity({ kind: 'competitor', key: 'postmarkapp.test' }),
      );
      const surfaceId = ids.get(
        entityIdentity({ kind: 'website', key: 'postmarkapp.test' }),
      );
      const capabilityId = ids.get(
        entityIdentity({ kind: 'capability', key: 'send-email' }),
      );
      const otherCapabilityId = ids.get(
        entityIdentity({ kind: 'capability', key: 'batch-email' }),
      );
      if (
        !productId ||
        !competitorId ||
        !surfaceId ||
        !capabilityId ||
        !otherCapabilityId
      )
        throw new Error('Entities were not stored.');

      const vault = createBrandVaultService({
        database: runtime.db,
        snapshots: undefined,
        research: { publish: () => Promise.resolve() },
        reportFailure: (error) => {
          throw error;
        },
      });

      await expect(
        vault.addFact(admin, scope.workspaceId, {
          entityId: capabilityId,
          attribute: 'belongs_to',
          value: {},
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        vault.addFact(admin, scope.workspaceId, {
          entityId: capabilityId,
          attribute: 'belongs_to',
          value: {},
          linkedEntityId: otherCapabilityId,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        vault.addFact(admin, scope.workspaceId, {
          entityId: capabilityId,
          attribute: 'belongs_to',
          value: {},
          linkedEntityId: competitorId,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        vault.addFact(admin, scope.workspaceId, {
          entityId: surfaceId,
          attribute: 'belongs_to',
          value: {},
          linkedEntityId: competitorId,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await vault.addFact(admin, scope.workspaceId, {
        entityId: competitorId,
        attribute: 'competes_with',
        value: { why: 'Transactional email' },
        linkedEntityId: productId,
      });

      const competitorSurface = await vault.addFact(admin, scope.workspaceId, {
        entityId: surfaceId,
        attribute: 'belongs_to',
        value: {},
        linkedEntityId: competitorId,
      });
      expect(competitorSurface.linkedEntityId).toBe(competitorId);

      const accepted = await vault.addFact(admin, scope.workspaceId, {
        entityId: capabilityId,
        attribute: 'belongs_to',
        value: {},
        linkedEntityId: productId,
      });
      expect(accepted.linkedEntityId).toBe(productId);
    });
  });

  // Fails if addCompetitor skips domain normalization, allows duplicate active
  // websites, drops the competes_with link, fails to re-add a previously
  // deleted competitor, or triggers full research instead of a person publish.
  it('adds a competitor, prevents duplicate active websites, and allows re-adding after deletion', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      if (graph.organization.external_auth_id === null)
        throw new Error('Expected an external organization.');
      const admin = accessContextService.requireAdmin(
        await accessContextService.requireOrganization(runtime.db, {
          mode: 'direct_user',
          caller: {
            type: 'user',
            externalAuthUserId: graph.user.external_auth_id,
          },
          authority: { externalAuthUserId: graph.user.external_auth_id },
          externalAuthOrgId: graph.organization.external_auth_id,
          externalAuthSessionId: 'brand-vault-add-competitor',
          tokenId: 'brand-vault-add-competitor',
          issuedAt: new Date('2026-11-27T00:00:00Z'),
          expiresAt: new Date('2026-11-27T01:00:00Z'),
        }),
      );
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const now = new Date('2026-11-27T00:00:00Z');
      const ids = await ensureEntities(runtime.db, {
        ...scope,
        now,
        entities: [
          { kind: 'company', key: 'mailer.test' },
          { kind: 'product', key: 'mailer-api' },
        ],
      });
      const companyId = ids.get(
        entityIdentity({ kind: 'company', key: 'mailer.test' }),
      );
      const productId = ids.get(
        entityIdentity({ kind: 'product', key: 'mailer-api' }),
      );
      if (!companyId || !productId)
        throw new Error('Entities were not stored.');
      await insertPersonFact(runtime.db, {
        ...scope,
        userId: graph.user.id,
        now,
        entityId: companyId,
        attribute: 'name',
        value: { text: 'Mailer' },
        linkedEntityId: null,
      });
      const requested: { data: { trigger: string } }[] = [];
      const vault = createBrandVaultService({
        database: runtime.db,
        snapshots: undefined,
        research: {
          publish: (event) => {
            requested.push(event);
            return Promise.resolve();
          },
        },
        reportFailure: (error) => {
          throw error;
        },
      });

      await expect(
        vault.addCompetitor(admin, scope.workspaceId, {
          name: 'Invalid',
          domain: 'not a website',
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      const added = await vault.addCompetitor(admin, scope.workspaceId, {
        name: 'Postmark',
        domain: 'https://www.postmarkapp.test/pricing',
      });
      expect(added).toEqual({
        id: expect.any(String) as string,
        name: 'Postmark',
        domain: 'postmarkapp.test',
        competesWithEntityId: companyId,
      });
      expect(requested.map((event) => event.data.trigger)).toEqual(['person']);

      await expect(
        vault.addCompetitor(admin, scope.workspaceId, {
          name: 'Postmark Duplicate',
          domain: 'postmarkapp.test',
        }),
      ).rejects.toBeInstanceOf(ConflictError);

      const forProduct = await vault.addCompetitor(admin, scope.workspaceId, {
        name: 'PostBox',
        domain: 'postbox.test',
        competesWithEntityId: productId,
        why: 'Transactional email API',
      });
      expect(forProduct.competesWithEntityId).toBe(productId);

      const page = await vault.get(admin, scope.workspaceId);
      const postmark = page.entities.find((entity) => entity.id === added.id);
      expect(postmark?.domain).toBe('postmarkapp.test');
      expect(
        postmark?.facts.find((fact) => fact.attribute === 'name')?.value,
      ).toEqual({ text: 'Postmark' });
      expect(
        postmark?.facts.find((fact) => fact.attribute === 'competes_with')
          ?.linkedEntityId,
      ).toBe(companyId);

      // Delete all live facts of Postmark, then re-add the same domain.
      for (const fact of postmark?.facts ?? []) {
        await vault.deleteFact(admin, {
          workspaceId: scope.workspaceId,
          factId: fact.id,
        });
      }
      const readded = await vault.addCompetitor(admin, scope.workspaceId, {
        name: 'Postmark',
        domain: 'postmarkapp.test',
      });
      expect(readded.id).toBe(added.id);
      expect(readded.domain).toBe('postmarkapp.test');
    });
  });

  // Fails if POST /v1/workspaces/:workspaceId/brand-vault/competitors drops
  // Admin RBAC (allowing Members), stops returning 201 on create, or fails to
  // map invalid domains to 400 and duplicate websites to 409.
  it('enforces Admin RBAC and HTTP status codes on POST .../brand-vault/competitors', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      if (graph.organization.external_auth_id === null)
        throw new Error('Expected an external organization.');
      const memberUser = await userBuilder().insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: memberUser.id,
        role: 'member',
      }).insert(runtime.db);

      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const now = new Date('2026-11-27T00:00:00Z');
      const ids = await ensureEntities(runtime.db, {
        ...scope,
        now,
        entities: [{ kind: 'company', key: 'mailer.test' }],
      });
      const companyId = ids.get(
        entityIdentity({ kind: 'company', key: 'mailer.test' }),
      );
      if (!companyId) throw new Error('Company entity was not stored.');
      await insertPersonFact(runtime.db, {
        ...scope,
        userId: graph.user.id,
        now,
        entityId: companyId,
        attribute: 'name',
        value: { text: 'Mailer' },
        linkedEntityId: null,
      });

      const principals = new Map<string, AuthenticatedPrincipal>([
        [
          'admin-token',
          {
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: graph.user.external_auth_id,
            },
            authority: { externalAuthUserId: graph.user.external_auth_id },
            externalAuthOrgId: graph.organization.external_auth_id,
            externalAuthSessionId: 'sess-admin',
            tokenId: 'tok-admin',
            issuedAt: now,
            expiresAt: new Date(now.getTime() + 3_600_000),
          },
        ],
        [
          'member-token',
          {
            mode: 'direct_user',
            caller: {
              type: 'user',
              externalAuthUserId: memberUser.external_auth_id,
            },
            authority: { externalAuthUserId: memberUser.external_auth_id },
            externalAuthOrgId: graph.organization.external_auth_id,
            externalAuthSessionId: 'sess-member',
            tokenId: 'tok-member',
            issuedAt: now,
            expiresAt: new Date(now.getTime() + 3_600_000),
          },
        ],
      ]);

      const brandVaultService = createBrandVaultService({
        database: runtime.db,
        snapshots: undefined,
        research: { publish: () => Promise.resolve() },
        reportFailure: (error) => {
          throw error;
        },
      });
      const app = Fastify();
      await app.register(databasePlugin, {
        database: { ...runtime, close: () => Promise.resolve() },
      });
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      await app.register(requestContextPlugin);
      await app.register(errorHandlerPlugin, {
        telemetry: createNoopTelemetry(),
      });
      await app.register(authenticationPlugin, {
        verifier: {
          verifyAccessToken: (token: string) => {
            const principal = principals.get(token);
            if (!principal) return Promise.reject(new Error('Invalid token'));
            return Promise.resolve(principal);
          },
        },
        accessContext: accessContextService,
      });
      await app.register(brandVaultRoutes, { brandVaultService });
      await app.ready();

      try {
        const url = `/v1/workspaces/${scope.workspaceId}/brand-vault/competitors`;

        const memberRes = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: 'Bearer member-token' },
          payload: { name: 'Postmark', domain: 'postmarkapp.test' },
        });
        expect(memberRes.statusCode).toBe(403);

        const badRes = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: 'Bearer admin-token' },
          payload: { name: 'Bad', domain: 'not a website' },
        });
        expect(badRes.statusCode).toBe(400);

        const createdRes = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: 'Bearer admin-token' },
          payload: {
            name: 'Postmark',
            domain: 'https://www.postmarkapp.test/pricing',
          },
        });
        expect(createdRes.statusCode).toBe(201);
        expect(createdRes.json()).toEqual({
          id: expect.any(String) as string,
          name: 'Postmark',
          domain: 'postmarkapp.test',
          competesWithEntityId: companyId,
        });

        const dupRes = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: 'Bearer admin-token' },
          payload: { name: 'Postmark', domain: 'postmarkapp.test' },
        });
        expect(dupRes.statusCode).toBe(409);
      } finally {
        await app.close();
      }
    });
  });
});
