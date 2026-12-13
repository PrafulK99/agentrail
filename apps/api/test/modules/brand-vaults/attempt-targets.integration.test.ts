import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  hasSurfaceWithoutCredential,
  listGettingInSurfaces,
} from '../../../src/modules/brand-vaults/attempts/getting-in-repository.js';
import { listKeySurfaces } from '../../../src/modules/brand-vaults/attempts/keys-repository.js';
import { saveCredentialFromAttempt } from '../../../src/modules/simulation-credentials/attempt-credentials.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * What getting in and keys may target, on PostgreSQL (checkpoint 2's seam
 * review, 2026-11-21): a surface the record still states, or one holding a
 * live credential of ours; never one research retired.
 */

const NOW = new Date('2026-11-21T12:00:00Z');
type Scope = { orgId: string; workspaceId: string };

async function entity(
  runtime: DatabaseRuntime,
  scope: Scope,
  kind: 'web_app' | 'sign_up' | 'api',
  key: string,
  fact: 'live' | 'deleted' | 'none',
) {
  const { id } = await runtime.db
    .insertInto('brand_entities')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId, kind, key })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (fact !== 'none')
    await runtime.db
      .insertInto('brand_facts')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        entity_id: id,
        attribute: 'host',
        value: JSON.stringify({ host: key.split('/')[0] }),
        status: fact,
        status_changed_at: NOW,
      })
      .execute();
  return id;
}

/** Our login or key on a surface, as an attempt saves it. */
async function credential(
  runtime: DatabaseRuntime,
  scope: Scope,
  surfaceEntityId: string,
  surfaceKind: 'sign_up' | 'api',
) {
  const attempt = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: surfaceKind === 'api' ? 'keys' : 'getting_in',
      surface: surfaceKind,
      started_at: NOW,
      ended_at: NOW,
      result: 'done',
      model: 'anthropic:claude-sonnet-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await saveCredentialFromAttempt(runtime.db, Buffer.alloc(32, 9), {
    ...scope,
    attemptId: attempt.id,
    surfaceEntityId,
    surfaceKind,
    credential:
      surfaceKind === 'api'
        ? {
            kind: 'api_key',
            login: null,
            secret: 'ag_test_key',
            signInUrl: null,
          }
        : {
            kind: 'login',
            login: 'agentrail-test+0195b2aa@agentmail.to',
            secret: 'a-password-0195b2aa',
            signInUrl: 'https://jobboard.test/sign-in',
          },
    now: NOW,
  });
}

describe('getting in and keys targets', () => {
  // Fails if someone lists surfaces with no live fact and no credential
  // (a surface research retired held the workspace at refused for good), or
  // drops the fact-less surface holding our login or key (JobBoard'
  // `sign_up:jobboard.test` and `api:jobboard.test` on argus-d1).
  it('lists a stated surface and one holding our credential, never a retired one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await entity(runtime, scope, 'web_app', 'jobboard.test/app', 'live');
      await entity(runtime, scope, 'web_app', 'old.jobboard.test', 'deleted');
      const signUp = await entity(
        runtime,
        scope,
        'sign_up',
        'jobboard.test',
        'none',
      );
      await credential(runtime, scope, signUp, 'sign_up');
      await entity(runtime, scope, 'api', 'jobboard.test/api', 'live');
      await entity(runtime, scope, 'api', 'old-api.jobboard.test', 'deleted');
      const api = await entity(runtime, scope, 'api', 'jobboard.test', 'none');
      await credential(runtime, scope, api, 'api');

      expect(
        (await listGettingInSurfaces(runtime.db, scope)).map(
          ({ kind, key }) => `${kind}:${key}`,
        ),
      ).toEqual(['web_app:jobboard.test/app', 'sign_up:jobboard.test']);
      expect(
        (await listKeySurfaces(runtime.db, scope)).map(
          ({ kind, key }) => `${kind}:${key}`,
        ),
      ).toEqual(['api:jobboard.test/api', 'api:jobboard.test']);
    });
  });

  // Fails if someone counts a surface research retired: a workspace with
  // nothing to sign up for would stay refused for an API the record no
  // longer states.
  it('lets no retired surface keep a workspace waiting on a credential', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      await entity(runtime, scope, 'api', 'old-api.jobboard.test', 'deleted');
      expect(await hasSurfaceWithoutCredential(runtime.db, scope)).toBe(false);
      await entity(runtime, scope, 'api', 'jobboard.test/api', 'live');
      expect(await hasSurfaceWithoutCredential(runtime.db, scope)).toBe(true);
    });
  });
});
