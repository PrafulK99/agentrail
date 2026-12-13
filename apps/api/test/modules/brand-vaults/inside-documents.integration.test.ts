import type { BrandVaultSnapshot, ExploreReport } from '@agentrail/contracts';
import type { DatabaseRuntime, Json } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { InvariantViolationError } from '../../../src/errors/index.js';
import { insideDocuments } from '../../../src/modules/brand-vaults/attempts/inside-documents.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { envelope } from '../../support/brand-attempts.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * Which attempts the job lister reads a map from (explore-attempts LLD
 * §4.5, §4.6): only explore attempts on the web app that ended with a
 * result. An attempt ended as ours keeps the report it sent, which the API
 * refused, so it must never reach the lister.
 */

const ENDED = new Date('2026-11-20T12:20:00.000Z');

const map = (name: string): ExploreReport => ({
  result: 'done',
  sections: [
    {
      name,
      url: `https://mailer.test/${name.toLowerCase()}`,
      line: null,
      purpose: `the ${name.toLowerCase()}`,
      canDo: [{ text: 'send an email', control: 'button "Send email"' }],
      needsPlan: false,
      event: { file: 'pages', seq: 2 },
    },
  ],
  tools: [],
  resources: [],
  prompts: [],
  commands: [],
  cli: null,
  notOpened: [],
  forcedFirst: null,
  stoppedReason: null,
  stoppedBy: null,
  notMadeReason: null,
  endedEvent: null,
  leftBehind: [],
});

const snapshot = (workspaceId: string): BrandVaultSnapshot => ({
  schemaVersion: 2,
  workspaceId,
  versionId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
  company: {
    key: 'mailer',
    facts: {},
    surfaces: [],
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  },
  products: [
    {
      key: 'transactional-email',
      facts: {
        name: [
          {
            id: '1f2e3d4c-5b6a-4987-8a6b-5c4d3e2f1a0b',
            status: 'accepted',
            value: { text: 'Transactional email' },
          },
        ],
      },
      surfaces: [],
      capabilities: [],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    },
  ],
  competitors: [],
});

async function insertExplore(
  runtime: DatabaseRuntime,
  scope: { orgId: string; workspaceId: string },
  row: {
    readonly surface: 'web_app' | 'mcp_server';
    readonly ended: 'result' | 'ours' | 'running';
    readonly report: ExploreReport | null;
  },
): Promise<string> {
  const inserted = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'explore',
      model: 'anthropic:claude-opus-5-5',
      product_key: null,
      capability_key: null,
      surface: row.surface,
      started_at: new Date('2026-11-20T12:00:00.000Z'),
      ended_at: row.ended === 'running' ? null : ENDED,
      result: row.ended === 'result' ? 'done' : null,
      failure_cause:
        row.ended === 'ours'
          ? "The attempt's report cites events its record does not hold."
          : null,
      report:
        row.report === null
          ? null
          : (envelope({ agent: row.report }) as unknown as Json),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return inserted.id;
}

describe('the maps the job lister reads', () => {
  // Fails if someone lets an attempt ended as ours (its refused report kept),
  // one still running, or an MCP server's attempt feed the job lister.
  it('reads only web-app explore attempts that ended with a result', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const ids = [
        await insertExplore(runtime, scope, {
          surface: 'web_app',
          ended: 'result',
          report: map('Emails'),
        }),
        await insertExplore(runtime, scope, {
          surface: 'web_app',
          ended: 'ours',
          report: map('Refused'),
        }),
        await insertExplore(runtime, scope, {
          surface: 'web_app',
          ended: 'running',
          report: null,
        }),
        await insertExplore(runtime, scope, {
          surface: 'mcp_server',
          ended: 'result',
          report: map('Tools'),
        }),
      ];
      const documents = await insideDocuments(
        {
          database: runtime.db,
          company: () => Promise.resolve({ name: 'Mailer' }),
          snapshot: () => Promise.resolve(snapshot(scope.workspaceId)),
        },
        scope,
        ids,
      );
      const read = documents.get('transactional-email') ?? [];
      expect(read.map(({ attemptId }) => attemptId)).toEqual([ids[0]]);
      expect(read[0]?.text).toContain('Section: Emails');
    });
  });

  // Fails if someone drops the workspace from the read: another workspace's
  // attempt would become this company's map.
  it("refuses another workspace's attempt", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mine = await insertActiveOrganizationGraph(runtime.db);
      const theirs = await insertActiveOrganizationGraph(runtime.db);
      const theirAttempt = await insertExplore(
        runtime,
        {
          orgId: theirs.organization.id,
          workspaceId: theirs.workspace.id,
        },
        { surface: 'web_app', ended: 'result', report: map('Emails') },
      );
      const scope = {
        orgId: mine.organization.id,
        workspaceId: mine.workspace.id,
      };
      await expect(
        insideDocuments(
          {
            database: runtime.db,
            company: () => Promise.resolve({ name: 'Mailer' }),
            snapshot: () => Promise.resolve(snapshot(scope.workspaceId)),
          },
          scope,
          [theirAttempt],
        ),
      ).rejects.toBeInstanceOf(InvariantViolationError);
    });
  });
});
