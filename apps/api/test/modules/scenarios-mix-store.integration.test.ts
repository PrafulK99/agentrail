import { randomUUID } from 'node:crypto';

import type { BrandVaultSnapshot } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  createScenarioGenerationService,
  type MixPlan,
} from '../../src/modules/scenarios/service.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import {
  MAILER_FACT,
  mailerSnapshot,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';

// The mix's store against the real tables: every new ask running, never
// twice, and the archive of the old pipeline's generated scenarios.

const fact = <Value>(value: Value, entity?: { kind: string; key: string }) => ({
  id: randomUUID(),
  status: 'accepted' as const,
  value,
  ...(entity === undefined ? {} : { entity }),
});

/** Mailer's vault version with three situations (or those given) and its job done on the API. */
function snapshotWithSituations(
  situationKeys: readonly string[] = ['spam', 'receipts', 'domain'],
): BrandVaultSnapshot {
  const snapshot = mailerSnapshot();
  return {
    ...snapshot,
    products: snapshot.products.map((product) => ({
      ...product,
      capabilities: product.capabilities.map((capability) => ({
        ...capability,
        facts: {
          ...capability.facts,
          done_on: [fact({}, { kind: 'api', key: 'api.mailer.test' })],
        },
      })),
      situations: situationKeys.map((key) => ({
        key,
        facts: {
          situation: [
            fact({ text: `the ${key} situation`, wants: 'it fixed' }),
          ],
        },
      })),
    })),
  } as BrandVaultSnapshot;
}

const sendEmailContent = buildWorkflowContent(mailerSnapshot(), {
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
}).content;

/** The store reads no snapshot of its own: the plan and the store are given it. */
const noReader = {
  currentVersionId: () => Promise.resolve(undefined),
  readVaultSnapshot: () => Promise.resolve(snapshotWithSituations()),
};

async function workspace(executor: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(executor);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const vault = await executor
    .insertInto('brand_vault_versions')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId })
    .returning('id')
    .executeTakeFirstOrThrow();
  const claudeCode = await simulationAgentBuilder({
    name: 'claude-code',
  }).insert(executor);
  const sonnet = await simulationAgentModelBuilder({
    agentId: claudeCode.id,
    model: 'claude-sonnet-5-5',
  }).insert(executor);
  const topic = await executor
    .insertInto('topics')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      name: 'mailer',
      created_by: graph.user.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const workflow = await executor
    .insertInto('workflows')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      product_key: 'mailer',
      capability_key: 'send-email',
      surface: 'api',
      title: 'Send an email',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('workflow_versions')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      workflow_id: workflow.id,
      version: 1,
      content: JSON.stringify(sendEmailContent),
      brand_vault_version_id: vault.id,
      product_start: 'test_account',
      status: 'gating',
    })
    .execute();
  return {
    graph,
    scope,
    topicId: topic.id,
    workflowId: workflow.id,
    agentModelId: sonnet.id,
  } as const;
}

/** A scenario someone stored before the mix: running, no rank. */
async function oldScenario(
  executor: DatabaseExecutor,
  input: {
    scope: { orgId: string; workspaceId: string };
    topicId: string;
    createdBy: string | null;
    editedBy?: string;
  },
) {
  const row = await executor
    .insertInto('scenarios')
    .values({
      org_id: input.scope.orgId,
      workspace_id: input.scope.workspaceId,
      product_key: 'mailer',
      topic_id: input.topicId,
      kind: 'not_named',
      created_by: input.createdBy,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('scenario_versions')
    .values(
      [null, ...(input.editedBy === undefined ? [] : [input.editedBy])].map(
        (createdBy, index) => ({
          org_id: input.scope.orgId,
          workspace_id: input.scope.workspaceId,
          scenario_id: row.id,
          version: index + 1,
          ask_text: 'an old ask',
          created_by: index === 0 ? input.createdBy : createdBy,
        }),
      ),
    )
    .execute();
  return row.id;
}

/** One written ask for every slot the plan holds. */
function asksFor(plan: MixPlan) {
  return plan.lines.flatMap((line) =>
    line.slots.map(({ slotKey }) => ({
      slotKey,
      text: `an ask for ${slotKey}`,
      sourceUrl: null,
    })),
  );
}

async function newAsks(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('scenarios')
    .select(['id', 'rank', 'held_out', 'situation_key', 'workflow_id', 'kind'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('rank', 'is not', null)
    .orderBy('rank')
    .execute();
}

describe('storing the mix', () => {
  it('stores every new ask running, however many there are', async () => {
    // Fails if someone puts a cap back on the running places: with a
    // person's two scenarios already running and 25 situations, the asks
    // past the cap would be stored held out.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope, topicId } = await workspace(runtime.db);
      for (let n = 0; n < 2; n += 1)
        await oldScenario(runtime.db, {
          scope,
          topicId,
          createdBy: graph.user.id,
        });
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const snapshot = snapshotWithSituations(
        Array.from({ length: 25 }, (_, n) => `situation-${String(n)}`),
      );
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      await service.store(scope, {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      });

      const stored = await newAsks(runtime.db, scope);
      expect(stored.length).toBeGreaterThan(25);
      expect(stored.filter(({ held_out }) => held_out)).toEqual([]);
    });
  });

  it('stores nothing twice and never moves an ask that exists', async () => {
    // Fails if someone drops the store's second coverage read (a replayed
    // step would store every ask again) or re-ranks existing asks.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await workspace(runtime.db);
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      const input = {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      };
      await service.store(scope, input);
      const before = await newAsks(runtime.db, scope);

      await service.store(scope, input);
      expect(await newAsks(runtime.db, scope)).toEqual(before);
      expect(
        (await service.plan(scope, snapshot, { workflowAsks: true })).lines,
      ).toEqual([]);
    });
  });

  it("archives the old pipeline's untouched generated scenarios", async () => {
    // Fails if the archive leaves an untouched old generated scenario
    // running, takes a person's scenario, or takes a generated one a person
    // rewrote.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope, topicId } = await workspace(runtime.db);
      const untouched = await oldScenario(runtime.db, {
        scope,
        topicId,
        createdBy: null,
      });
      const rewritten = await oldScenario(runtime.db, {
        scope,
        topicId,
        createdBy: null,
        editedBy: graph.user.id,
      });
      const persons = await oldScenario(runtime.db, {
        scope,
        topicId,
        createdBy: graph.user.id,
      });
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      const result = await service.store(scope, {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      });

      expect(result.archived).toBe(1);
      const live = await runtime.db
        .selectFrom('scenarios')
        .select(['id', 'deleted_by'])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('rank', 'is', null)
        .where('deleted_at', 'is', null)
        .execute();
      expect(live.map(({ id }) => id).sort()).toEqual(
        [rewritten, persons].sort(),
      );
      const audit = await runtime.db
        .selectFrom('audit_events')
        .select(['action', 'resource_id'])
        .where('org_id', '=', scope.orgId)
        .where('resource_id', '=', untouched)
        .execute();
      expect(audit).toEqual([
        { action: 'scenario.deleted', resource_id: untouched },
      ]);
    });
  });

  it('writes a deleted ask again', async () => {
    // Fails if someone lets a soft-deleted ask cover its slot.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await workspace(runtime.db);
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      await service.store(scope, {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      });
      await runtime.db
        .updateTable('scenarios')
        .set({ deleted_at: new Date() })
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('situation_key', '=', 'receipts')
        .where('workflow_id', 'is', null)
        .execute();
      const again = await service.plan(scope, snapshot, { workflowAsks: true });
      expect(
        again.lines.flatMap(({ slots }) => slots.map(({ slotKey }) => slotKey)),
      ).toEqual(['standalone:receipts']);
    });
  });

  it("files every ask under the line's topic, tags it, and links the default agent/models", async () => {
    // Fails if someone creates a second topic beside a person's "mailer",
    // tags a choice ask as a job ask, or stores an ask without the default
    // agent/models (the schedule runs a scenario only on those it links).
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, topicId, workflowId, agentModelId } = await workspace(
        runtime.db,
      );
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      await service.store(scope, {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      });

      const rows = await runtime.db
        .selectFrom('scenarios as s')
        .leftJoin('scenario_tags as st', 'st.scenario_id', 's.id')
        .leftJoin('tags as t', 't.id', 'st.tag_id')
        .select(['s.workflow_id', 's.topic_id', 't.slug'])
        .where('s.org_id', '=', scope.orgId)
        .where('s.workspace_id', '=', scope.workspaceId)
        .execute();
      expect(new Set(rows.map(({ topic_id }) => topic_id))).toEqual(
        new Set([topicId]),
      );
      const slugsOf = (workflow: string | null) =>
        new Set(
          rows
            .filter(({ workflow_id }) => workflow_id === workflow)
            .map(({ slug }) => slug),
        );
      expect(slugsOf(workflowId)).toEqual(
        new Set(['intent_implement', 'stage_integration']),
      );
      expect(slugsOf(null)).toEqual(new Set(['intent_research']));
      const links = await runtime.db
        .selectFrom('scenario_agent_models')
        .select('agent_model_id')
        .distinct()
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .execute();
      expect(links).toEqual([{ agent_model_id: agentModelId }]);
    });
  });

  it("writes the new mix's head-to-head even where an old generated one stood", async () => {
    // Fails if someone lets the old pipeline's rows (which the first store
    // archives) hold places in the mix: the head-to-head would be planned as
    // covered, then archived, and left empty.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, topicId } = await workspace(runtime.db);
      await runtime.db
        .insertInto('scenarios')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          topic_id: topicId,
          kind: 'head_to_head',
          competitor_key: 'postmarkapp.test',
          created_by: null,
        })
        .execute();
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      expect(
        plan.lines.flatMap(({ slots }) => slots.map(({ slotKey }) => slotKey)),
      ).toContain('head_to_head:mailer:postmarkapp.test');
    });
  });

  it("writes asks for a person's workflow that names no job", async () => {
    // Fails if someone keys a person's workflow by its job: one added in the
    // product names none, and would get no asks.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope } = await workspace(runtime.db);
      const added = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          title: 'Export the bounced emails',
          created_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      const line = plan.lines.find(({ productKey }) => productKey === 'mailer');
      expect(line?.slots.slice(0, 2).map(({ slotKey }) => slotKey)).toEqual([
        `person_workflow:${added.id}:named`,
        `person_workflow:${added.id}:not_named`,
      ]);
      expect(line?.question.jobs).toContainEqual({
        id: 'j1',
        text: 'Export the bounced emails',
        needs_first: [],
      });
    });
  });

  it("gives the line's getting-started workflow to the account found first", async () => {
    // Fails if someone reads the accounts in any order but the brand
    // entities' creation: "app.mailer.test" sorts first and was inserted
    // first, but was found second.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await workspace(runtime.db);
      await runtime.db
        .insertInto('brand_entities')
        .values(
          (
            [
              // Inserted first but found later: only created_at puts zz first.
              ['app.mailer.test', new Date('2026-11-10')],
              ['zz.mailer.test', new Date('2026-11-01')],
            ] as const
          ).map(([key, created_at]) => ({
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            kind: 'web_app' as const,
            key,
            created_at,
          })),
        )
        .execute();
      const started = await runtime.db
        .insertInto('workflows')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          capability_key: 'mailer/getting-started',
          surface: 'web_app',
          title: 'Get started with Mailer',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const base = snapshotWithSituations();
      const snapshot = {
        ...base,
        company: {
          ...base.company,
          surfaces: [
            ...base.company.surfaces,
            ...['app.mailer.test', 'zz.mailer.test'].map((key) => ({
              kind: 'web_app' as const,
              key,
              facts: {},
            })),
          ],
        },
      };
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      expect(
        plan.rows['getting_started:mailer:zz.mailer.test:named']?.workflowId,
      ).toBe(started.id);
    });
  });

  it("counts a person's workflow of a job among that job's surfaces", async () => {
    // Fails if someone counts only generated places: the API ask of a job a
    // person also does on the web app would be told no other way exists, and
    // would drop the words that say which way the person means.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, scope } = await workspace(runtime.db);
      await runtime.db
        .insertInto('workflows')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          capability_key: 'send-email',
          surface: 'web_app',
          title: 'Send an email from the dashboard',
          created_by: graph.user.id,
        })
        .execute();
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      const line = plan.lines.find(({ productKey }) => productKey === 'mailer');
      const apiAsk = line?.slots.find(
        ({ slotKey }) => slotKey === 'workflow:mailer:send-email:api:named',
      );
      expect(
        line?.question.slots.find(({ id }) => id === apiAsk?.id),
      ).toMatchObject({ way: 'the API', other_ways: true });
    });
  });

  it("gives the writer each named product's website and its alternative's", async () => {
    // Fails if someone writes a name where a domain belongs (the competitor's
    // name, the company's name) or keeps a website surface's path: an agent
    // given "Mailer" alone, or a page address, can reach another company.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope } = await workspace(runtime.db);
      const base = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const fallback = await service.plan(scope, base, { workflowAsks: true });
      const line = fallback.lines.find(
        ({ productKey }) => productKey === 'mailer',
      );
      expect(line?.question.line.website).toBe('mailer.test');
      expect(line?.question.alternatives).toEqual([
        { id: 'c1', names: ['Postmark'], website: 'postmarkapp.test' },
      ]);

      // A line with a website surface of its own takes that surface's host.
      const withOwnSite = {
        ...base,
        products: base.products.map((product) => ({
          ...product,
          surfaces: [
            ...product.surfaces,
            {
              kind: 'website' as const,
              key: 'send.mailer.example/broadcasts',
              facts: {},
            },
          ],
        })),
      };
      const own = await service.plan(scope, withOwnSite, {
        workflowAsks: true,
      });
      expect(
        own.lines.find(({ productKey }) => productKey === 'mailer')?.question
          .line.website,
      ).toBe('send.mailer.example');
    });
  });

  // Fails if discovery's attempt order ignores a person's choice of surface
  // (decided 2026-11-21): a pair removed from a surface would keep being
  // attempted and keep its places, and a workflow moved to another surface
  // would never be attempted there and stay a goal.
  it('attempts a moved workflow on its new surface and never the surface it left', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { graph, scope, workflowId } = await workspace(db);
      const service = createScenarioGenerationService({
        database: db,
        snapshots: {
          currentVersionId: () => Promise.resolve(randomUUID()),
          readVaultSnapshot: () => Promise.resolve(snapshotWithSituations()),
        },
      });
      const pairsOf = async () =>
        (await service.attemptOrderFor(scope, [])).map(
          ({ capabilityKey, surface, asks }) =>
            `${capabilityKey}@${surface}:${asks}`,
        );
      expect(await pairsOf()).toContain('send-email@api:running');

      // Moved to the CLI, as the move does: the workflow's surface, the
      // person who moved it, and the API remembered as removed.
      await db
        .updateTable('workflows')
        .set({ surface: 'cli', created_by: graph.user.id })
        .where('id', '=', workflowId)
        .execute();
      await db
        .insertInto('workflow_surfaces_removed')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          product_key: 'mailer',
          capability_key: 'send-email',
          surface: 'api',
        })
        .execute();
      const after = await pairsOf();
      expect(after[0]).toBe('send-email@cli:running');
      expect(after.some((pair) => pair.startsWith('send-email@api'))).toBe(
        false,
      );
    });
  });

  // Fails if the store trusts its plan for a workflow moved while the run's
  // model calls were in flight: it would store the asks worded for the
  // surface the workflow left, and the move's own generation would then find
  // its places covered and never write them for the new surface.
  it('stores no ask for a workflow moved between the plan and the store', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { graph, scope, workflowId } = await workspace(db);
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: db,
        snapshots: noReader,
      });
      const plan = await service.plan(scope, snapshot, { workflowAsks: true });
      expect(Object.values(plan.rows).map((row) => row.workflowId)).toContain(
        workflowId,
      );
      // The move: another surface, the mover as its person.
      await db
        .updateTable('workflows')
        .set({ surface: 'cli', created_by: graph.user.id })
        .where('id', '=', workflowId)
        .execute();
      await service.store(scope, {
        snapshot,
        model: 'claude-test',
        plan,
        asks: asksFor(plan),
      });
      expect(
        (await newAsks(db, scope)).filter(
          (row) => row.workflow_id === workflowId,
        ),
      ).toEqual([]);
    });
  });

  it("tells the writer the code a workflow's run starts in", async () => {
    // Fails if someone drops the starter from the writer's slot: an ask about
    // code would then invent a repository, a branch or a pull request the run
    // does not have.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { scope, workflowId } = await workspace(runtime.db);
      const snapshot = snapshotWithSituations();
      const service = createScenarioGenerationService({
        database: runtime.db,
        snapshots: noReader,
      });
      const projectOfSendEmail = async () => {
        const plan = await service.plan(scope, snapshot, {
          workflowAsks: true,
        });
        const line = plan.lines.find(
          ({ productKey }) => productKey === 'mailer',
        );
        const slot = line?.slots.find(
          ({ slotKey }) => slotKey === 'workflow:mailer:send-email:api:named',
        );
        return line?.question.slots.find(({ id }) => id === slot?.id)?.project;
      };
      expect(await projectOfSendEmail()).toBe('none');

      const starter = await runtime.db
        .selectFrom('simulation_starter_repositories')
        .select(['id', 'ref', 'display_name'])
        .where('is_default', '=', true)
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('workflow_versions')
        .set({
          starter_repository_id: starter.id,
          starter_revision: starter.ref,
        })
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('workflow_id', '=', workflowId)
        .execute();
      expect(await projectOfSendEmail()).toContain(starter.display_name);
    });
  });
});
