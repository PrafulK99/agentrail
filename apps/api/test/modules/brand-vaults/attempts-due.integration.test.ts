import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { duePairs } from '../../../src/modules/brand-vaults/attempts/attempts-due.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * Which (job, surface) pairs discovery attempts (explore-attempts LLD D2),
 * read over a workspace with no attempts yet.
 */

const LINE = 'jobboard';
const JOB = 'jobboard/find-gigs-to-apply-for';

/** JobBoard's record, its company's website listed or not. */
function recordWith(website: boolean, workspaceId: string): BrandVaultSnapshot {
  return {
    schemaVersion: 2,
    workspaceId,
    versionId: '0194a1d8-0000-7000-8000-00000000a001',
    company: {
      key: 'jobboard.test',
      facts: {},
      surfaces: website
        ? [{ kind: 'website', key: 'jobboard.test', facts: {} }]
        : [],
      capabilities: [],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    },
    products: [],
    competitors: [],
  } as unknown as BrandVaultSnapshot;
}

describe('the pairs discovery attempts', () => {
  // Fails if someone leaves the public website out of the attempted
  // surfaces, asks it for access it never has (JobBoard's website job
  // stayed a goal with no steps, checkpoint 5, 2026-11-21), or opens one
  // where the record lists no website, whose task cannot name its address
  // and would fail as ours on every run. A web app with no signed-in browser
  // is still not attempted.
  it.each([
    ['listed', true, ['website']],
    ['not listed', false, []],
  ])(
    'attempts a website job with no access where the website is %s, and never a web app without a login',
    async (_listed, website, surfaces) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const due = await duePairs(
          {
            database: runtime.db,
            snapshot: () =>
              Promise.resolve(recordWith(website, scope.workspaceId)),
            access: () => Promise.resolve('none'),
            hasHandedLogin: () => Promise.resolve(false),
            attemptOrder: () =>
              Promise.resolve(
                (['website', 'web_app'] as const).map((surface) => ({
                  productKey: LINE,
                  capabilityKey: JOB,
                  surface,
                  asks: 'running' as const,
                })),
              ),
            now: () => new Date('2026-11-21T15:00:00Z'),
          },
          scope,
          { regenerate: false, attemptedThisRun: [], again: [] },
        );
        expect(due.map(({ surface }) => surface)).toEqual(surfaces);
      });
    },
  );
});
