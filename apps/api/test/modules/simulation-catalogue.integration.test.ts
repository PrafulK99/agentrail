import type { DatabaseExecutor } from '@agentrail/db';
import { expect, it } from 'vitest';

import { BASELINE_EXTERNAL_AUTH_ID } from '../../src/modules/simulations/baseline-repository.js';
import {
  BASELINE_ASK,
  createSimulationCatalogueService,
  DO_NOTHING_AGENT,
} from '../../src/modules/simulations/catalogue-service.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * Registering an agent against a real database. Deploy and the weekly image
 * refresh both register every agent, so what this does to the catalogue and
 * to the scenarios that link it happens on each of them.
 */

const NOW = new Date('2026-09-28T10:00:00.000Z');
const IMAGE = { imageDigest: `sha256:${'a'.repeat(64)}` };
const CODEX = { ...IMAGE, name: 'codex', imageReference: 'argus/run-codex' };

type Scope = { org_id: string; workspace_id: string };

async function modelIds(executor: DatabaseExecutor) {
  const rows = await executor
    .selectFrom('simulation_agent_models')
    .select(['id', 'model'])
    .execute();
  return Object.fromEntries(rows.map((row) => [row.model, row.id]));
}

/** A generated Mailer scenario narrowed to these agent models. */
async function scenarioLinkedTo(
  executor: DatabaseExecutor,
  scope: Scope,
  agentModelIds: string[],
) {
  const topic = await executor
    .insertInto('topics')
    .values({ ...scope, name: 'Transactional email', created_by: null })
    .returning('id')
    .executeTakeFirstOrThrow();
  const { id } = await executor
    .insertInto('scenarios')
    .values({
      ...scope,
      product_key: 'mailer',
      topic_id: topic.id,
      kind: 'not_named',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('scenario_agent_models')
    .values(
      agentModelIds.map((agentModelId) => ({
        ...scope,
        scenario_id: id,
        agent_model_id: agentModelId,
      })),
    )
    .execute();
  return id;
}

// Also fails if someone offers the do-nothing agent in a picker.
it('retires the models a registration leaves out, and moves what linked them to the agent default', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const catalogue = createSimulationCatalogueService({
      database: db,
      timeBudgetSeconds: 1800,
      now: () => NOW,
    });
    await catalogue.register({
      ...CODEX,
      models: ['openai/gpt-5.3-codex', 'openai/gpt-6.1-sol'],
    });
    await catalogue.register({
      ...IMAGE,
      name: 'claude-code',
      imageReference: 'argus/run-claude-code',
      models: ['anthropic/claude-opus-5-5'],
    });
    // Registered, and never offered in a picker.
    await catalogue.register({
      ...IMAGE,
      name: DO_NOTHING_AGENT.agent,
      imageReference: 'argus/run-do-nothing',
      models: ['none/none'],
    });
    const id = await modelIds(db);
    const retiredId = id['gpt-5.3-codex']!;
    const solId = id['gpt-6.1-sol']!;
    const opusId = id['claude-opus-5-5']!;

    const graph = await insertActiveOrganizationGraph(db, {
      userExternalAuthId: 'external-catalogue',
      orgExternalAuthId: 'external-catalogue-org',
    });
    const scope = {
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
    };
    // On the model about to go alone; on it and the default already; and on
    // it and another agent's model.
    const alone = await scenarioLinkedTo(db, scope, [retiredId]);
    const both = await scenarioLinkedTo(db, scope, [retiredId, solId]);
    const other = await scenarioLinkedTo(db, scope, [retiredId, opusId]);

    const result = await catalogue.register({
      ...CODEX,
      models: ['openai/gpt-6.1-sol', 'openai/gpt-6-astra', 'openai/gpt-6-luna'],
    });

    expect(result).toMatchObject({
      retired: [{ provider: 'openai', model: 'gpt-5.3-codex' }],
      moved: {
        to: { provider: 'openai', model: 'gpt-6.1-sol' },
        scenarios: 3,
      },
    });
    expect(
      (await catalogue.listSelectable()).items.map((item) => item.model).sort(),
    ).toEqual(['claude-opus-5-5', 'gpt-6-astra', 'gpt-6-luna', 'gpt-6.1-sol']);

    const links = await db
      .selectFrom('scenario_agent_models')
      .select(['scenario_id', 'agent_model_id'])
      .execute();
    expect(
      links.map((row) => [row.scenario_id, row.agent_model_id]).sort(),
    ).toEqual(
      [
        [alone, solId],
        [both, solId],
        [other, opusId],
        [other, solId],
      ].sort(),
    );

    const facts = await db
      .selectFrom('audit_events')
      .select(['org_id', 'action', 'resource_id'])
      .where('actor_ref', '=', 'simulation-catalogue')
      // Each new image's baseline launch is audited too (runtime LLD 13.3).
      .where('resource_type', 'in', ['simulation_agent_model', 'scenario'])
      .execute();
    expect(
      facts.map((fact) => [fact.resource_id, fact.action, fact.org_id]).sort(),
    ).toEqual(
      [
        [retiredId, 'simulation_agent_model.retired', null],
        [alone, 'scenario.updated', scope.org_id],
        [both, 'scenario.updated', scope.org_id],
        [other, 'scenario.updated', scope.org_id],
      ].sort(),
    );
  });
}, 120_000);

it('refuses a list that drops a model in use without the default to move it to', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const catalogue = createSimulationCatalogueService({
      timeBudgetSeconds: 1800,
      database: db,
      now: () => NOW,
    });
    await catalogue.register({
      ...CODEX,
      models: ['openai/gpt-5.3-codex', 'openai/gpt-6.1-sol'],
    });
    const id = await modelIds(db);
    const graph = await insertActiveOrganizationGraph(db, {
      userExternalAuthId: 'external-catalogue-refused',
      orgExternalAuthId: 'external-catalogue-refused-org',
    });
    const scenario = await scenarioLinkedTo(
      db,
      { org_id: graph.organization.id, workspace_id: graph.workspace.id },
      [id['gpt-5.3-codex']!],
    );

    // Codex's default, gpt-6.1-sol, is left out as well: the scenario would have
    // nowhere to go.
    const result = await catalogue.register({
      ...CODEX,
      models: ['openai/gpt-6-astra'],
    });

    expect(result).toEqual({
      kind: 'no_replacement',
      agent: 'codex',
      dropped: [
        { provider: 'openai', model: 'gpt-5.3-codex' },
        { provider: 'openai', model: 'gpt-6.1-sol' },
      ],
      defaultModel: 'gpt-6.1-sol',
    });
    // Nothing was written: both models still run, the new one is not there,
    // and the scenario links what it did.
    expect(
      (await catalogue.listSelectable()).items.map((item) => item.model).sort(),
    ).toEqual(['gpt-5.3-codex', 'gpt-6.1-sol']);
    const links = await db
      .selectFrom('scenario_agent_models')
      .select('agent_model_id')
      .where('scenario_id', '=', scenario)
      .execute();
    expect(links.map((row) => row.agent_model_id)).toEqual([
      id['gpt-5.3-codex'],
    ]);
  });
}, 120_000);

it('retires a model no scenario uses even when the list leaves out the default', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const catalogue = createSimulationCatalogueService({
      timeBudgetSeconds: 1800,
      database: runtime.db,
      now: () => NOW,
    });
    await catalogue.register({
      ...CODEX,
      models: ['openai/gpt-5.3-codex', 'openai/gpt-6.1-sol'],
    });

    // Fails if someone drops the in-use check: a deploy that retires unused
    // models would be refused for want of a default nothing needs.
    expect(
      await catalogue.register({ ...CODEX, models: ['openai/gpt-6-astra'] }),
    ).toMatchObject({
      kind: 'registered',
      retired: [
        { provider: 'openai', model: 'gpt-5.3-codex' },
        { provider: 'openai', model: 'gpt-6.1-sol' },
      ],
      moved: null,
    });
  });
}, 120_000);

it('counts a scenario linked to two retired models once', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const catalogue = createSimulationCatalogueService({
      timeBudgetSeconds: 1800,
      database: db,
      now: () => NOW,
    });
    await catalogue.register({
      ...CODEX,
      models: [
        'openai/gpt-5.3-codex',
        'openai/gpt-6-astra',
        'openai/gpt-6.1-sol',
      ],
    });
    const id = await modelIds(db);
    const graph = await insertActiveOrganizationGraph(db, {
      userExternalAuthId: 'external-catalogue-twice',
      orgExternalAuthId: 'external-catalogue-twice-org',
    });
    const scenario = await scenarioLinkedTo(
      db,
      { org_id: graph.organization.id, workspace_id: graph.workspace.id },
      [id['gpt-5.3-codex']!, id['gpt-6-astra']!],
    );

    // Fails if someone counts links instead of scenarios: the scenario would
    // count twice and get two audit facts.
    expect(
      await catalogue.register({ ...CODEX, models: ['openai/gpt-6.1-sol'] }),
    ).toMatchObject({ moved: { scenarios: 1 } });
    expect(
      await db
        .selectFrom('audit_events')
        .select('action')
        .where('resource_id', '=', scenario)
        .execute(),
    ).toEqual([{ action: 'scenario.updated' }]);
  });
}, 120_000);

// Fails if someone launches a baseline on every registration rather than on
// a new image, puts it outside the baseline organization, or on another model
// than the first listed (runtime LLD 13.3).
it('launches one baseline run for each new image, on its first listed model', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const catalogue = createSimulationCatalogueService({
      database: db,
      timeBudgetSeconds: 1800,
      now: () => NOW,
    });
    const baselines = () =>
      db
        .selectFrom('simulation_runs')
        .innerJoin(
          'organizations',
          'organizations.id',
          'simulation_runs.org_id',
        )
        .select([
          'organizations.external_auth_id',
          'simulation_runs.model',
          'simulation_runs.agent_image_digest',
          'simulation_runs.prompt_text',
          'simulation_runs.mcp_setting',
        ])
        .where('simulation_runs.run_kind', '=', 'baseline')
        .orderBy('simulation_runs.created_at')
        .execute();

    const models = ['openai/gpt-6.1-sol', 'openai/gpt-6-astra'];
    await catalogue.register({ ...CODEX, models });
    await catalogue.register({ ...CODEX, models });
    expect(await baselines()).toEqual([
      {
        external_auth_id: BASELINE_EXTERNAL_AUTH_ID,
        model: 'gpt-6.1-sol',
        agent_image_digest: IMAGE.imageDigest,
        prompt_text: BASELINE_ASK,
        mcp_setting: 'found',
      },
    ]);

    const next = `sha256:${'b'.repeat(64)}`;
    await catalogue.register({ ...CODEX, imageDigest: next, models });
    expect((await baselines()).map((row) => row.agent_image_digest)).toEqual([
      IMAGE.imageDigest,
      next,
    ]);
  });
});
