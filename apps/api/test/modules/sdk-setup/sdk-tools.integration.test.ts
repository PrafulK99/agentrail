import { randomUUID } from 'node:crypto';

import { sdkSetupLocalPlanSchema } from '@agentrail/contracts';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../../../src/access/access-context-service.js';
import { agentTools } from '../../../src/modules/agent-tools/catalog.js';
import { createAgentMcpServer } from '../../../src/modules/agent-tools/mcp-server.js';
import { createSdkToolHandlers } from '../../../src/modules/agent-tools/sdk-handlers.js';
import { createOrganizationSwitchService } from '../../../src/modules/organization-switches/index.js';
import { createSdkSetupLocalRuns } from '../../../src/modules/sdk-setup/index.js';
import { UNTRUSTED_NOTICE } from '../../../src/modules/agent-tools/tool-kit.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import {
  addPlanRepository,
  type Graph,
  insertAttempt,
  type SeededWorkspace,
  seedWorkspace,
  snapshotOf,
} from './attempt-fixtures.js';

/**
 * The `sdk` tools as an MCP client sees them, over the real Local Runner
 * service and PostgreSQL: who is offered them, and what `sdk_get_repo_plan` may hand back.
 */

const SDK_TOOLS = ['sdk_get_repo_plan', 'sdk_report_local_run'];
const FULL_NAME = 'example-org/web';
const COLLECTOR_ORIGIN = 'https://collector.example.com';
const BROWSER_KEY = `ajp_${'p'.repeat(43)}`;

function contextOf(graph: Graph): OrganizationAccessContext {
  return {
    principal: {} as OrganizationAccessContext['principal'],
    userId: graph.user.id,
    attribution: {
      caller: { type: 'user', userId: graph.user.id },
      authorityUserId: graph.user.id,
      authenticationMode: 'direct_user',
    },
    orgId: graph.organization.id,
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    membershipId: graph.membership.id,
    role: graph.membership.role,
  };
}

/** An MCP client of a server built for `graph`'s person, as the route builds one per request. */
async function clientOf(
  runtime: DatabaseRuntime,
  graph: Graph,
  sdkSetup: boolean,
) {
  const localRuns = createSdkSetupLocalRuns({
    database: runtime.db,
    setup: { enabled: sdkSetup, organizationIds: null },
    github: undefined,
    collectorOrigin: COLLECTOR_ORIGIN,
  });
  const unused = () => Promise.reject(new Error('Only the sdk tools run here'));
  const server = createAgentMcpServer({
    context: contextOf(graph),
    readOnly: false,
    tools: agentTools,
    handlers: {
      ...Object.fromEntries(agentTools.map((tool) => [tool.name, unused])),
      ...createSdkToolHandlers({
        context: createOrganizationSwitchService({ database: runtime.db }),
        sdkSetup: localRuns,
      }),
    },
    state: {},
    views: { 'simulation-run': '<html></html>' },
    agentrailFeedback: false,
    sdkSetup: localRuns.availableTo(graph.organization.id),
    webAppUrl: 'https://app.example.com',
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'sdk-tools-test', version: '0.0.0' });
  await client.connect(clientTransport);
  const listed = async () =>
    (await client.listTools()).tools
      .map((tool) => tool.name)
      .filter((name) => name.startsWith('sdk_'));
  return { client, listed };
}

/** A queued local run of a browser site whose linked source carries the public key. */
async function browserRun(runtime: DatabaseRuntime, seeded: SeededWorkspace) {
  const repository = await addPlanRepository(runtime.db, seeded, {
    githubRepositoryId: 7200,
    fullName: FULL_NAME,
  });
  const base = snapshotOf({
    planId: seeded.planId,
    planRepositoryId: repository,
    githubRepositoryId: 7200,
    fullName: FULL_NAME,
  });
  await insertAttempt(runtime.db, seeded, repository, {
    status: 'queued',
    mode: 'local',
    snapshot: {
      ...base,
      services: [
        {
          appPath: '.',
          kind: 'browser',
          framework: 'Next.js',
          manifestPath: 'package.json',
          sdk: 'agentrail-browser',
          sdkVersion: '0.5.1',
          existingSdkRange: null,
          serviceName: 'www.example.com',
          hosts: ['www.example.com'],
          firstParty: ['api.example.com'],
          sessionCookieDomain: 'example.com',
          source: {
            id: randomUUID(),
            kind: 'browser',
            variables: [],
            publicKey: BROWSER_KEY,
          },
        },
      ],
    },
  });
  return repository;
}

const REPORT = JSON.stringify({
  services: [
    {
      appPath: '.',
      kind: 'browser',
      outcome: 'set_up',
      summary: 'Added agentrail-browser to the Next.js site.',
    },
  ],
});

describe('the sdk tools', () => {
  // Fails if someone gives either tool the member role, or lists them for an
  // organization setup is not available to (product doc Q7, HLD §14).
  it('are listed only to an Admin, and only where setup is available', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const admin = await insertActiveOrganizationGraph(runtime.db);
      const member = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });

      const on = await clientOf(runtime, admin, true);
      const off = await clientOf(runtime, admin, false);
      const asMember = await clientOf(runtime, member, true);
      const memberCall = asMember.client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: {
          workspaceId: member.workspace.id,
          planId: randomUUID(),
          repository: FULL_NAME,
        },
      });

      expect(await on.listed()).toEqual(SDK_TOOLS);
      expect(await off.listed()).toEqual([]);
      expect(await asMember.listed()).toEqual([]);
      // Not registered, so answered as a tool that does not exist.
      await expect(memberCall).rejects.toThrow(
        'Tool sdk_get_repo_plan not found',
      );
    });
  });

  // Fails if someone adds the hash key, a source's secret or any key but a
  // linked browser source's public one to the plan's answer (HLD §8,
  // product doc Q15).
  it("return no key but a linked browser source's public one", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      await browserRun(runtime, seeded);
      const { hash_key: hashKey } = await runtime.db
        .selectFrom('workspaces')
        .select('hash_key')
        .where('id', '=', seeded.workspaceId)
        .executeTakeFirstOrThrow();
      const { client } = await clientOf(runtime, seeded.graph, true);

      const answer = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: {
          workspaceId: seeded.workspaceId,
          planId: seeded.planId,
          repository: 'Example-Org/Web',
        },
      });

      expect(answer.isError, JSON.stringify(answer.content)).toBeFalsy();
      const text = JSON.stringify(answer);
      expect(new Set(text.match(/aj[a-z]_[A-Za-z0-9_-]{8,}/gu))).toEqual(
        new Set([BROWSER_KEY]),
      );
      expect(text).not.toContain(hashKey);
      expect(text).not.toContain('sk-argus-');
    });
  });

  // Fails if someone resolves --repo across workspaces, as when the plan's
  // or the repository's read loses its tenant predicates (HLD §4.5).
  it("refuse another workspace's plan", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      await browserRun(runtime, seeded);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const { client } = await clientOf(runtime, other, true);

      const answer = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: {
          workspaceId: other.workspace.id,
          planId: seeded.planId,
          repository: FULL_NAME,
        },
      });

      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.content)).not.toContain(BROWSER_KEY);
    });
  });

  // Fails if the MCP tool drops the local instruction fields from its answer.
  it('returns the local instruction pack with the collector and report path', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      await browserRun(runtime, seeded);
      const { client } = await clientOf(runtime, seeded.graph, true);

      const read = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: { planId: seeded.planId, repository: FULL_NAME },
      });

      expect(read.isError).toBeFalsy();
      const plan = sdkSetupLocalPlanSchema.parse(read.structuredContent);
      expect(plan.instructionPackVersion).toMatch(/^\S+$/u);
      expect(plan.instructions).toContain(COLLECTOR_ORIGIN);
      expect(plan.reportPath).toBe('.agentrail/setup-report.json');
    });
  });

  // Fails if someone calls the report tool's service with another
  // workspace than the caller's default when workspaceId is omitted, drops
  // its input on the way, or stops marking the plan's answer untrusted.
  it('read and report a local run in the default workspace, the plan marked untrusted', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const repository = await browserRun(runtime, seeded);
      const { client } = await clientOf(runtime, seeded.graph, true);

      const read = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: { planId: seeded.planId, repository: FULL_NAME },
      });
      const plan = read.structuredContent as { attemptId: string };
      const reported = await client.callTool({
        name: 'sdk_report_local_run',
        arguments: {
          planId: seeded.planId,
          repositoryId: repository,
          attemptId: plan.attemptId,
          report: REPORT,
        },
      });

      expect(JSON.stringify(read.content)).toContain(UNTRUSTED_NOTICE);
      expect(reported.isError, JSON.stringify(reported.content)).toBeFalsy();
      expect(reported.structuredContent).toMatchObject({
        attempt: { id: plan.attemptId, status: 'reported', pullRequest: null },
      });
      const row = await runtime.db
        .selectFrom('sdk_setup_attempts')
        .select(['status', 'report'])
        .where('id', '=', plan.attemptId)
        .executeTakeFirstOrThrow();
      expect(row).toMatchObject({
        status: 'reported',
        report: { services: [{ kind: 'browser', outcome: 'set_up' }] },
      });
    });
  });

  // Fails if someone resolves the plan of a sibling workspace in the same
  // organization through the tools.
  it("refuse a sibling workspace's plan", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      await browserRun(runtime, seeded);
      const sibling = await workspaceBuilder({
        orgId: seeded.orgId,
        createdBy: seeded.userId,
      }).insert(runtime.db);
      const { client } = await clientOf(runtime, seeded.graph, true);

      const answer = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: {
          workspaceId: sibling.id,
          planId: seeded.planId,
          repository: FULL_NAME,
        },
      });

      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.content)).not.toContain(BROWSER_KEY);
    });
  });

  // Fails if someone picks one of two repositories that answer to the same
  // owner/name, after a rename on GitHub, instead of refusing.
  it("refuse a name two of the plan's repositories answer to", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      await browserRun(runtime, seeded);
      await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: 7201,
        fullName: FULL_NAME,
      });
      const { client } = await clientOf(runtime, seeded.graph, true);

      const answer = await client.callTool({
        name: 'sdk_get_repo_plan',
        arguments: {
          workspaceId: seeded.workspaceId,
          planId: seeded.planId,
          repository: FULL_NAME,
        },
      });

      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer.content)).toContain('share that name');
      expect(JSON.stringify(answer.content)).not.toContain(BROWSER_KEY);
    });
  });
});
