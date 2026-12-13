import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';
import type {
  Scenario,
  ScenarioDetail,
  ScenarioWriteRequest,
} from '@agentrail/contracts';
import { accessContextService } from '../../src/access/access-context-service.js';
import { encodeOrderedKeysCursor } from '../../src/domain/keyset-cursor.js';
import { databasePlugin } from '../../src/plugins/database.js';
import { authenticationPlugin } from '../../src/plugins/authentication.js';
import {
  createRequestId,
  requestContextPlugin,
} from '../../src/plugins/request-context.js';
import {
  scenarioModule,
  createScenarioManagementService,
  type AskTurnedOn,
} from '../../src/modules/scenarios/index.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';

const HEADERS = { authorization: 'Bearer scenario-test' };
// Synthetic asks against the captured Mailer facts; no provider or runner is called.
const definition: ScenarioWriteRequest = {
  productKey: 'mailer',
  workflowId: null,
  topicId: '',
  kind: 'named',
  competitorKey: null,
  ask: 'Use Mailer to send the welcome message.',
  persona: null,
  heldOut: false,
  tagIds: [],
  agentModelIds: [],
};

describe('scenario management HTTP and committed PostgreSQL state', () => {
  // Fails if someone overwrites a saved ask instead of inserting its next version,
  // accepts an old ask as the base of an edit, or leaves scheduling links on deletion.
  it('preserves immutable asks, refuses stale edits and removes only live links on deletion', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const vault = await runtime.db
        .insertInto('brand_vault_versions')
        .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const built = buildWorkflowContent(mailerSnapshot(), {
        title: 'Send an email',
        steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
        results: [
          {
            title: 'An email was accepted',
            confirmsStep: 1,
            confirmedBy: MAILER_FACT.sendApi,
            readBack: null,
            repoFile: null,
          },
        ],
        seeds: [],
        starter: 'nextjs',
        personFirst: [],
        overlayFiles: [],
      });
      const workflow = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          title: 'Send an email',
          created_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          workflow_id: workflow.id,
          version: 1,
          content: JSON.stringify(built.content),
          brand_vault_version_id: vault.id,
          product_start: built.productStart,
          status: 'ready',
          created_by: graph.user.id,
        })
        .execute();
      await runtime.db
        .insertInto('workflow_versions')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          workflow_id: workflow.id,
          version: 2,
          content: JSON.stringify(built.content).replaceAll(
            '/emails',
            '/synthetic-new-path',
          ),
          brand_vault_version_id: vault.id,
          product_start: built.productStart,
          status: 'gating',
          created_by: graph.user.id,
        })
        .execute();
      const topic = await runtime.db
        .insertInto('topics')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          name: 'Customer messages',
          created_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const tag = await runtime.db
        .insertInto('tags')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          name: 'Welcome',
          slug: 'welcome',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const agent = await simulationAgentBuilder({ name: 'codex' }).insert(
        runtime.db,
      );
      const model = await simulationAgentModelBuilder({
        agentId: agent.id,
        model: 'gpt-6.1-sol',
      }).insert(runtime.db);
      const principal: AuthenticatedPrincipal = {
        mode: 'direct_user',
        caller: {
          type: 'user',
          externalAuthUserId: graph.user.external_auth_id,
        },
        authority: { externalAuthUserId: graph.user.external_auth_id },
        externalAuthOrgId: graph.organization.external_auth_id!,
        externalAuthSessionId: 'scenario-session',
        tokenId: 'scenario-token',
        issuedAt: new Date('2026-11-01'),
        expiresAt: new Date('2027-01-01'),
      };
      const snapshots = {
        currentVersionId: () => Promise.resolve(vault.id),
        readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
      };
      const service = createScenarioManagementService({
        database: runtime.db,
        snapshots,
        askTurnedOn: { askTurnedOn: () => Promise.resolve() },
      });
      const app = Fastify({ genReqId: createRequestId });
      await app.register(databasePlugin, {
        database: { ...runtime, close: () => Promise.resolve() },
      });
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      await app.register(requestContextPlugin);
      await app.register(authenticationPlugin, {
        verifier: { verifyAccessToken: () => Promise.resolve(principal) },
        accessContext: accessContextService,
      });
      await app.register(scenarioModule, { scenarioService: service });
      const url = `/v1/workspaces/${scope.workspaceId}/scenarios`;
      try {
        const input = {
          ...definition,
          workflowId: workflow.id,
          topicId: topic.id,
          tagIds: [tag.id],
          agentModelIds: [model.id],
        };
        const created = await app.inject({
          method: 'POST',
          url,
          headers: HEADERS,
          payload: input,
        });
        expect(created.statusCode, created.body).toBe(201);
        const first = created.json<ScenarioDetail>();
        const edited = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...input,
            ask: 'Use Mailer to send a password reset message.',
            baseVersionId: first.currentVersion.id,
            baseState: input,
          },
        });
        expect(edited.statusCode, edited.body).toBe(200);
        const second = edited.json<ScenarioDetail>();
        expect(edited.json()).not.toHaveProperty('versions');
        const history = await app.inject({
          method: 'GET',
          url: `${url}/${first.id}/versions?limit=1`,
          headers: HEADERS,
        });
        expect(history.statusCode, history.body).toBe(200);
        const historyPage = history.json<{
          items: { ask: string }[];
          nextCursor: string;
        }>();
        expect(historyPage.items.map((version) => version.ask)).toEqual([
          'Use Mailer to send a password reset message.',
        ]);
        const earlier = await app.inject({
          method: 'GET',
          url: `${url}/${first.id}/versions?limit=1&cursor=${encodeURIComponent(historyPage.nextCursor)}`,
          headers: HEADERS,
        });
        expect(earlier.json()).toMatchObject({
          items: [{ ask: input.ask }],
          nextCursor: null,
        });
        expect(second.currentVersion.id).not.toBe(first.currentVersion.id);
        const persisted = await runtime.db
          .selectFrom('scenario_versions')
          .select(['id', 'ask_text', 'version'])
          .where('scenario_id', '=', first.id)
          .orderBy('version')
          .execute();
        expect(persisted).toEqual([
          { id: first.currentVersion.id, ask_text: input.ask, version: 1 },
          {
            id: second.currentVersion.id,
            ask_text: second.currentVersion.ask,
            version: 2,
          },
        ]);
        const stale = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...input,
            baseVersionId: first.currentVersion.id,
            baseState: input,
          },
        });
        expect(stale.statusCode, stale.body).toBe(409);
        // User-authored scenarios are no longer blocked by ask-wording heuristics
        // (checkAsk remains only in auto-drafting).
        const allowedNotNamed = await app.inject({
          method: 'POST',
          url,
          headers: HEADERS,
          payload: {
            ...input,
            workflowId: null,
            kind: 'not_named',
            surface: 'api',
            starterMode: 'empty',
            starterRepositoryId: null,
            judgeInstructions: 'Verify the script prints the created ID.',
          },
        });
        expect(allowedNotNamed.statusCode, allowedNotNamed.body).toBe(201);
        const createdFlexible = allowedNotNamed.json<ScenarioDetail>();
        expect(createdFlexible.surface).toBe('api');
        expect(createdFlexible.starterMode).toBe('empty');
        expect(createdFlexible.currentVersion.judgeInstructions).toBe(
          'Verify the script prints the created ID.',
        );
        // Archive the extra scenario via bulk archive so the list check below
        // sees only `first.id`.
        const archived = await app.inject({
          method: 'POST',
          url: `${url}/archive`,
          headers: HEADERS,
          payload: { scenarioIds: [createdFlexible.id] },
        });
        expect(archived.statusCode, archived.body).toBe(200);
        expect(archived.json()).toEqual({
          archivedScenarioIds: [createdFlexible.id],
        });
        const otherWorkspace = await workspaceBuilder({
          orgId: scope.orgId,
          createdBy: graph.user.id,
          name: 'Other product',
        }).insert(runtime.db);
        const foreign = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${otherWorkspace.id}/scenarios/${first.id}`,
          headers: HEADERS,
        });
        expect(foreign.statusCode, foreign.body).toBe(404);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: `/v1/workspaces/${otherWorkspace.id}/scenarios/${first.id}/versions`,
              headers: HEADERS,
            })
          ).statusCode,
        ).toBe(404);
        const foreignDelete = await app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${otherWorkspace.id}/scenarios/${first.id}`,
          headers: HEADERS,
        });
        expect(foreignDelete.statusCode, foreignDelete.body).toBe(404);
        const listed = await app.inject({
          method: 'GET',
          url,
          headers: HEADERS,
        });
        expect(listed.statusCode, listed.body).toBe(200);
        expect(
          listed.json<{ items: ScenarioDetail[] }>().items.map((s) => s.id),
        ).toEqual([first.id]);
        const options = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${scope.workspaceId}/scenario-options`,
          headers: HEADERS,
        });
        expect(options.statusCode, options.body).toBe(200);
        expect(
          options.json<{
            workflows: { id: string; surface: string | null }[];
          }>().workflows,
        ).toContainEqual(
          expect.objectContaining({ id: workflow.id, surface: null }),
        );
        // Direct endpoint mentions in user-authored prompts are allowed (no checkAsk rejection).
        const directEndpoint = await app.inject({
          method: 'POST',
          url,
          headers: HEADERS,
          payload: {
            ...input,
            ask: 'Use Mailer and POST /emails to send a message.',
          },
        });
        expect(directEndpoint.statusCode, directEndpoint.body).toBe(201);
        const directEndpointId = directEndpoint.json<ScenarioDetail>().id;
        expect(
          (
            await app.inject({
              method: 'DELETE',
              url: `${url}/${directEndpointId}`,
              headers: HEADERS,
            })
          ).statusCode,
        ).toBe(200);
        const metadata = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...input,
            ask: second.currentVersion.ask,
            heldOut: true,
            baseVersionId: second.currentVersion.id,
            baseState: {
              ...input,
              ask: second.currentVersion.ask,
              tagIds: [...input.tagIds, ...input.tagIds],
              agentModelIds: [...input.agentModelIds, ...input.agentModelIds],
            },
          },
        });
        expect(metadata.statusCode, metadata.body).toBe(200);
        expect(metadata.json<ScenarioDetail>().currentVersion.id).toBe(
          second.currentVersion.id,
        );
        expect(metadata.json<ScenarioDetail>().heldOut).toBe(true);
        // A metadata-only change keeps the ask version, but must still refuse
        // an older editor that would silently restore its metadata and links.
        const staleMetadata = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...input,
            ask: second.currentVersion.ask,
            baseVersionId: second.currentVersion.id,
            baseState: { ...input, ask: second.currentVersion.ask },
          },
        });
        expect(staleMetadata.statusCode, staleMetadata.body).toBe(409);
        const afterMetadata = await app.inject({
          method: 'GET',
          url: `${url}/${first.id}`,
          headers: HEADERS,
        });
        expect(afterMetadata.json<ScenarioDetail>().heldOut).toBe(true);
        expect(afterMetadata.json<ScenarioDetail>().currentVersion.id).toBe(
          second.currentVersion.id,
        );

        const linkedBase = {
          ...input,
          ask: second.currentVersion.ask,
          heldOut: true,
        };
        const linksOnly = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...linkedBase,
            tagIds: [],
            agentModelIds: [],
            baseVersionId: second.currentVersion.id,
            baseState: linkedBase,
          },
        });
        expect(linksOnly.statusCode, linksOnly.body).toBe(200);
        expect(linksOnly.json<ScenarioDetail>()).toMatchObject({
          currentVersion: { id: second.currentVersion.id },
          tagIds: [],
          agentModelIds: [],
        });
        const staleLinks = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...linkedBase,
            baseVersionId: second.currentVersion.id,
            baseState: linkedBase,
          },
        });
        expect(staleLinks.statusCode, staleLinks.body).toBe(409);
        const afterLinks = await app.inject({
          method: 'GET',
          url: `${url}/${first.id}`,
          headers: HEADERS,
        });
        expect(afterLinks.json<ScenarioDetail>()).toMatchObject({
          heldOut: true,
          tagIds: [],
          agentModelIds: [],
          currentVersion: { id: second.currentVersion.id },
        });
        // A fresh editor can save after the stale one was refused.
        const canonical = await app.inject({
          method: 'PATCH',
          url: `${url}/${first.id}`,
          headers: HEADERS,
          payload: {
            ...linkedBase,
            baseVersionId: second.currentVersion.id,
            baseState: { ...linkedBase, tagIds: [], agentModelIds: [] },
          },
        });
        expect(canonical.statusCode, canonical.body).toBe(200);
        const pair = await app.inject({
          method: 'POST',
          url,
          headers: HEADERS,
          payload: {
            ...input,
            workflowId: null,
            kind: 'head_to_head',
            competitorKey: 'postmarkapp.test',
            ask: 'Should I use Mailer or Postmark for welcome messages?',
            agentModelIds: [],
            tagIds: [],
          },
        });
        expect(pair.statusCode, pair.body).toBe(201);
        const page = await app.inject({
          method: 'GET',
          url: `${url}?limit=1`,
          headers: HEADERS,
        });
        const continuation = page.json<{
          items: { id: string }[];
          nextCursor: string;
        }>();
        expect(continuation.items.map((x) => x.id)).toEqual([first.id]);
        const next = await app.inject({
          method: 'GET',
          url: `${url}?limit=1&cursor=${encodeURIComponent(continuation.nextCursor)}`,
          headers: HEADERS,
        });
        expect(
          next.json<{ items: { id: string }[] }>().items.map((x) => x.id),
        ).toEqual([pair.json<ScenarioDetail>().id]);
        // Fails if request parsing changes a DB-valid legacy persona in the
        // optimistic precondition, preventing a person from correcting it.
        for (const oldPersona of ['\tEmail administrator\n', '\t']) {
          const legacyCreated = await app.inject({
            method: 'POST',
            url,
            headers: HEADERS,
            payload: input,
          });
          expect(legacyCreated.statusCode, legacyCreated.body).toBe(201);
          const legacy = legacyCreated.json<ScenarioDetail>();
          const legacyVersion = await runtime.db
            .insertInto('scenario_versions')
            .values({
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              scenario_id: legacy.id,
              version: 2,
              ask_text: input.ask,
              persona: oldPersona,
              created_by: graph.user.id,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          const currentLegacy = await app.inject({
            method: 'GET',
            url: `${url}/${legacy.id}`,
            headers: HEADERS,
          });
          expect(currentLegacy.statusCode, currentLegacy.body).toBe(200);
          const currentPersona =
            currentLegacy.json<ScenarioDetail>().currentVersion.persona;
          expect(currentPersona).toBe(oldPersona);
          const corrected = await app.inject({
            method: 'PATCH',
            url: `${url}/${legacy.id}`,
            headers: HEADERS,
            payload: {
              ...input,
              persona: ' Email administrator ',
              baseVersionId: legacyVersion.id,
              baseState: { ...input, persona: currentPersona },
            },
          });
          expect(corrected.statusCode, corrected.body).toBe(200);
          expect(corrected.json<ScenarioDetail>().currentVersion.persona).toBe(
            'Email administrator',
          );
          const savedPersonas = await runtime.db
            .selectFrom('scenario_versions')
            .select('persona')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('scenario_id', '=', legacy.id)
            .where('version', '>=', 2)
            .orderBy('version')
            .execute();
          expect(savedPersonas.map((version) => version.persona)).toEqual([
            oldPersona,
            'Email administrator',
          ]);
        }
        const context = accessContextService.requireAdmin(
          await accessContextService.requireOrganization(runtime.db, principal),
        );
        await runtime.db
          .updateTable('organization_memberships')
          .set({ role: 'member' })
          .where('org_id', '=', scope.orgId)
          .where('user_id', '=', graph.user.id)
          .execute();
        await expect(
          service.update(context, scope.workspaceId, first.id, {
            ...input,
            baseVersionId: second.currentVersion.id,
            baseState: { ...input, ask: second.currentVersion.ask },
          }),
        ).rejects.toMatchObject({ statusCode: 403 });
        await runtime.db
          .updateTable('organization_memberships')
          .set({ role: 'admin' })
          .where('org_id', '=', scope.orgId)
          .where('user_id', '=', graph.user.id)
          .execute();
        const deleted = await app.inject({
          method: 'DELETE',
          url: `${url}/${first.id}`,
          headers: HEADERS,
        });
        expect(deleted.statusCode, deleted.body).toBe(200);
        const row = await runtime.db
          .selectFrom('scenarios')
          .select('deleted_at')
          .where('id', '=', first.id)
          .executeTakeFirstOrThrow();
        expect(row.deleted_at).toBeInstanceOf(Date);
        expect(
          await runtime.db
            .selectFrom('scenario_tags')
            .selectAll()
            .where('scenario_id', '=', first.id)
            .execute(),
        ).toEqual([]);
        expect(
          await runtime.db
            .selectFrom('scenario_agent_models')
            .selectAll()
            .where('scenario_id', '=', first.id)
            .execute(),
        ).toEqual([]);
        expect(
          await runtime.db
            .selectFrom('scenario_versions')
            .select('id')
            .where('scenario_id', '=', first.id)
            .execute(),
        ).toHaveLength(2);
        const missing = await app.inject({
          method: 'GET',
          url: `${url}/${first.id}`,
          headers: HEADERS,
        });
        expect(missing.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  }, 120_000);
});

describe('scenario surfaces and turning a held-out ask on', () => {
  async function setUp(
    runtime: Parameters<
      Parameters<typeof withApiDatabaseTestFixture>[0]
    >[0]['runtime'],
  ) {
    const graph = await insertActiveOrganizationGraph(runtime.db);
    const scope = {
      orgId: graph.organization.id,
      workspaceId: graph.workspace.id,
    };
    const vault = await runtime.db
      .insertInto('brand_vault_versions')
      .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
      .returning('id')
      .executeTakeFirstOrThrow();
    const workflows = await runtime.db
      .insertInto('workflows')
      .values(
        (
          [
            ['send-email', 'api'],
            ['mailer/getting-started', 'web_app'],
          ] as const
        ).map(([capability_key, surface]) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          capability_key,
          surface,
          title: capability_key,
        })),
      )
      .returning('id')
      .execute();
    const topic = await runtime.db
      .insertInto('topics')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        name: 'Mailer',
        created_by: graph.user.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const sent: AskTurnedOn[] = [];
    /** Set to fail the turn-on send, as Inngest refusing it after the commit. */
    const sends = { fail: false };
    const principal: AuthenticatedPrincipal = {
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
      authority: { externalAuthUserId: graph.user.external_auth_id },
      externalAuthOrgId: graph.organization.external_auth_id!,
      externalAuthSessionId: 'scenario-session',
      tokenId: 'scenario-token',
      issuedAt: new Date('2026-11-01'),
      expiresAt: new Date('2027-01-01'),
    };
    const app = Fastify({ genReqId: createRequestId });
    await app.register(databasePlugin, {
      database: { ...runtime, close: () => Promise.resolve() },
    });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(requestContextPlugin);
    await app.register(authenticationPlugin, {
      verifier: { verifyAccessToken: () => Promise.resolve(principal) },
      accessContext: accessContextService,
    });
    await app.register(scenarioModule, {
      scenarioService: createScenarioManagementService({
        database: runtime.db,
        snapshots: {
          currentVersionId: () => Promise.resolve(vault.id),
          readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
        },
        askTurnedOn: {
          askTurnedOn: (request) => {
            if (sends.fail)
              return Promise.reject(new Error('Inngest answered 500'));
            sent.push(request);
            return Promise.resolve();
          },
        },
      }),
    });
    const url = `/v1/workspaces/${scope.workspaceId}/scenarios`;
    const create = async (workflowId: string | null, ask: string) => {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: HEADERS,
        payload: {
          ...definition,
          workflowId,
          topicId: topic.id,
          ask,
          heldOut: true,
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<ScenarioDetail>();
    };
    const update = async (
      scenario: ScenarioDetail,
      heldOut: boolean,
      status = 200,
    ) => {
      const state = {
        productKey: scenario.productKey,
        workflowId: scenario.workflowId,
        topicId: scenario.topicId,
        kind: scenario.kind,
        competitorKey: scenario.competitorKey,
        ask: scenario.currentVersion.ask,
        persona: scenario.currentVersion.persona,
        heldOut: scenario.heldOut,
        tagIds: scenario.tagIds,
        agentModelIds: scenario.agentModelIds,
      };
      const response = await app.inject({
        method: 'PATCH',
        url: `${url}/${scenario.id}`,
        headers: HEADERS,
        payload: {
          ...state,
          heldOut,
          baseVersionId: scenario.currentVersion.id,
          baseState: state,
        },
      });
      expect(response.statusCode, response.body).toBe(status);
      return response.json<ScenarioDetail>();
    };
    const read = async (id: string) =>
      (
        await app.inject({
          method: 'GET',
          url: `${url}/${id}`,
          headers: HEADERS,
        })
      ).json<ScenarioDetail>();
    const [job, gettingStarted] = workflows;
    return {
      app,
      url,
      scope,
      graph,
      sent,
      sends,
      create,
      update,
      read,
      job: job!.id,
      gettingStarted: gettingStarted!.id,
    };
  }

  it('asks for an attempt only for an ask that is on', async () => {
    // Fails if someone sends for a held-out ask, or sends a job scope for a
    // getting-started ask (getting started is getting in, not a job).
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, scope, sent, create, update, job, gettingStarted } =
        await setUp(runtime);
      try {
        const jobAsk = await create(
          job,
          'Use Mailer to send the welcome email.',
        );
        const startAsk = await create(gettingStarted, 'Set us up on Mailer.');
        const stillHeld = await update(jobAsk, true);
        expect(sent).toEqual([]);
        await update(stillHeld, false);
        await update(startAsk, false);
        expect(sent).toEqual([
          {
            ...scope,
            scope: {
              kind: 'job',
              productKey: 'mailer',
              capabilityKey: 'send-email',
              surface: 'api',
            },
          },
          {
            ...scope,
            scope: { kind: 'everything_due' },
          },
        ]);
      } finally {
        await app.close();
      }
    });
  });

  it('asks again on the next save when a turn-on send failed after its commit, until the attempt has ended', async () => {
    // Fails if someone sends only on the save that turns the ask on (a send
    // lost after that commit would leave the ask never attempted), changes
    // the event's id between later sends (Inngest could not drop a repeat),
    // keeps asking on later saves once the ask's attempt has ended, or stops
    // the save that turns the ask on from always asking (whether an attempt
    // is due again is discovery's rule, not "one ever ended").
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, scope, sent, sends, create, update, read, job } =
        await setUp(runtime);
      try {
        const ask = await create(job, 'Use Mailer to send the welcome email.');
        sends.fail = true;
        await update(ask, false, 500);
        sends.fail = false;
        // The Admin reopens the saved ask and saves it again.
        const reopened = await read(ask.id);
        expect(reopened.heldOut).toBe(false);
        await update(reopened, false);
        expect(sent).toEqual([
          {
            id: `ask-asked-again-${ask.id}-${job}`,
            ...scope,
            scope: {
              kind: 'job',
              productKey: 'mailer',
              capabilityKey: 'send-email',
              surface: 'api',
            },
          },
        ]);

        await runtime.db
          .insertInto('brand_attempts')
          .values({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind: 'job',
            model: 'claude-opus-5-5',
            product_key: 'mailer',
            capability_key: 'send-email',
            surface: 'api',
            started_at: new Date('2026-11-21T06:00:00Z'),
            ended_at: new Date('2026-11-21T06:00:00Z'),
            result: 'stopped',
            stopped_by: 'Sending needs a verified domain.',
          })
          .execute();
        sent.length = 0;
        await update(await read(ask.id), false);
        expect(sent).toEqual([]);

        // Held out and turned on again: that save always asks, with no id
        // a turn-on within Inngest's window could be dropped under.
        const held = await update(await read(ask.id), true);
        await update(held, false);
        expect(sent).toEqual([
          {
            ...scope,
            scope: {
              kind: 'job',
              productKey: 'mailer',
              capabilityKey: 'send-email',
              surface: 'api',
            },
          },
        ]);
      } finally {
        await app.close();
      }
    });
  });

  it("labels each ask with its workflow's surface, or any, and filters by it", async () => {
    // Fails if someone reads the surface from anywhere but the workflow, or
    // drops an ask with no workflow from the `any` filter.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, url, create, job } = await setUp(runtime);
      try {
        const onApi = await create(
          job,
          'Use Mailer to send the welcome email.',
        );
        const anywhere = await create(null, 'Use Mailer for our receipts.');
        const list = async (surface: string) =>
          (
            await app.inject({
              method: 'GET',
              url: `${url}?surface=${surface}`,
              headers: HEADERS,
            })
          ).json<{ items: Scenario[] }>().items;
        expect(
          (await list('api')).map(({ id, surface }) => [id, surface]),
        ).toEqual([[onApi.id, 'api']]);
        expect(
          (await list('any')).map(({ id, surface }) => [id, surface]),
        ).toEqual([[anywhere.id, 'any']]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if the lists filter on a different surface or pause state from
  // their rows, or let paging, assigned asks or a sibling change the counts.
  it('filters standalone scenarios and counts the other choices before paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { db } = runtime;
      const { app, url, scope, graph, create, job } = await setUp(runtime);
      try {
        const first = await create(null, 'Send the welcome email');
        const second = await create(null, 'Send the receipt');
        const paused = await create(null, 'Send the reminder');
        const cli = await create(null, 'Send a report');
        const untagged = await create(null, 'Send an alert');
        await create(job, 'Send the attached message');
        const unrelated = await create(null, 'Export contacts');
        await db
          .updateTable('scenarios')
          .set({ surface: 'api', held_out: false })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', 'in', [first.id, second.id, paused.id, unrelated.id])
          .execute();
        await db
          .updateTable('scenarios')
          .set({ paused_at: new Date() })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', paused.id)
          .execute();
        await db
          .updateTable('scenarios')
          .set({ surface: 'cli', held_out: false })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('id', '=', cli.id)
          .execute();

        const sibling = await workspaceBuilder({
          orgId: scope.orgId,
          createdBy: graph.user.id,
        }).insert(db);
        const otherScope = { org_id: scope.orgId, workspace_id: sibling.id };
        const topic = await db
          .insertInto('topics')
          .values({ ...otherScope, name: 'Mailer' })
          .returning('id')
          .executeTakeFirstOrThrow();
        const other = await db
          .insertInto('scenarios')
          .values({
            ...otherScope,
            topic_id: topic.id,
            product_key: 'mailer',
            kind: 'named',
            surface: 'api',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await db
          .insertInto('scenario_versions')
          .values({
            ...otherScope,
            scenario_id: other.id,
            version: 1,
            ask_text: 'Send the sibling message',
          })
          .execute();

        const list = async (surface: string, cursor?: string) => {
          const query = new URLSearchParams({
            unassigned: 'true',
            q: 'send',
            status: 'active',
            surface,
            limit: '1',
          });
          if (cursor !== undefined) query.set('cursor', cursor);
          const response = await app.inject({
            method: 'GET',
            url: `${url}?${query.toString()}`,
            headers: HEADERS,
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json<{
            items: Scenario[];
            counts: unknown;
            nextCursor: string | null;
          }>();
        };
        const page = await list('api');
        expect(page.items.map(({ id, surface }) => [id, surface])).toEqual([
          [first.id, 'api'],
        ]);
        expect(page.counts).toMatchObject({
          status: { active: 2, paused: 1 },
          surface: { api: 2, cli: 1, any: 1 },
        });
        expect(page.nextCursor).not.toBeNull();
        const next = await list('api', page.nextCursor!);
        expect(next.items.map(({ id }) => id)).toEqual([second.id]);
        expect(next.nextCursor).toBeNull();
        expect(next.counts).toEqual(page.counts);
        expect((await list('any')).items.map(({ id }) => id)).toEqual([
          untagged.id,
        ]);
      } finally {
        await app.close();
      }
    });
  });

  it('refuses a list cursor whose rank the rank column cannot hold', async () => {
    // Fails if someone drops the cursor's bound: PostgreSQL would refuse the
    // integer and the client would get a server error for its own mistake.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, url } = await setUp(runtime);
      try {
        const forged = encodeOrderedKeysCursor('scenarios', {
          ordering: 'rank.asc',
          value: 3_000_000_000,
          keys: ['01a1fb7c-de8e-7775-9c12-2bb1a9988444'],
        });
        const response = await app.inject({
          method: 'GET',
          url: `${url}?cursor=${forged}`,
          headers: HEADERS,
        });
        expect(response.statusCode, response.body).toBe(400);
      } finally {
        await app.close();
      }
    });
  });
});
