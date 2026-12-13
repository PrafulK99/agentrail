import { describe, expect, it } from 'vitest';

import { listRecordHosts } from '../../../src/modules/brand-vaults/attempts/keys-repository.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * The hosts a keys attempt is given, read from the workspace's entities and
 * its website on PostgreSQL, by the one rule every reader uses
 * (`placeEntry` in `domain/product-hosts.ts`).
 */

describe("a keys attempt's hosts", () => {
  // Fails if someone gives the keys attempt bare hosts again: for a
  // product whose site is github.com/acme/tool (company key github.com),
  // github.com would be the product's whole host, and any refusal there
  // the product refusing its key.
  // Also fails if someone scopes an MCP server to its transport path (its
  // /messages and OAuth routes would be refused), or reads a package's key
  // as an address.
  it('gives a site on a shared host only its path, and an own API and an MCP server their whole host', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await runtime.db
        .updateTable('workspaces')
        // As sign-up names it, from the website's own domain.
        .set({ website_url: 'https://github.com/acme/tool', name: 'Github' })
        .where('id', '=', scope.workspaceId)
        .execute();
      await runtime.db
        .insertInto('brand_entities')
        .values(
          (
            [
              ['company', 'github.com'],
              ['website', 'github.com/acme/tool'],
              ['api', 'api.acme-tool.test'],
              ['mcp_server', 'https://acme.mcp-host.test/sse'],
              ['cli', 'npm:@acme/cli'],
              ['web_app', 'app.acme-tool.test:8443'],
              ['docs', 'github.com/acme/tool/wiki'],
            ] as const
          ).map(([kind, key]) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind,
            key,
          })),
        )
        .execute();
      const hosts = await listRecordHosts(runtime.db, scope);
      expect(hosts).toContain('github.com/acme/tool');
      expect(hosts).toContain('api.acme-tool.test');
      expect(hosts).not.toContain('github.com');
      // The workspace's name, "Github" from sign-up, never makes github.com
      // the company's: its docs keep their path.
      expect(hosts).toContain('github.com/acme/tool/wiki');
      // An MCP server's whole host: it answers on more than its transport
      // path. A package's key is no address.
      expect(hosts).toContain('acme.mcp-host.test');
      expect(hosts.some((one) => one.includes('acme/cli'))).toBe(false);
      // A host with a port is an address, not a scheme.
      expect(hosts).toContain('app.acme-tool.test');
    });
  });

  // Fails if someone reads the company's research name wrongly (another
  // attribute, a deleted fact, another shape): a localised site, acme.test/en
  // for "Acme", would lose acme.test, and its docs be held to their path.
  it('keeps a domain named for the company by its research name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await runtime.db
        .updateTable('workspaces')
        .set({ website_url: 'https://acme.test/en' })
        .where('id', '=', scope.workspaceId)
        .execute();
      const rows = await runtime.db
        .insertInto('brand_entities')
        .values(
          (
            [
              ['company', 'acme.test'],
              ['website', 'acme.test/en'],
              ['docs', 'acme.test/docs'],
            ] as const
          ).map(([kind, key]) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind,
            key,
          })),
        )
        .returning(['id', 'kind'])
        .execute();
      const company = rows.find(({ kind }) => kind === 'company');
      if (company === undefined) throw new Error('no company entity');
      await runtime.db
        .insertInto('brand_facts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          entity_id: company.id,
          attribute: 'name',
          value: JSON.stringify({ text: 'Acme' }),
          status: 'live',
          status_changed_at: new Date('2026-11-21T12:00:00Z'),
        })
        .execute();
      const hosts = await listRecordHosts(runtime.db, scope);
      expect(hosts).toContain('acme.test');
      expect(hosts).not.toContain('acme.test/docs');
    });
  });
});
