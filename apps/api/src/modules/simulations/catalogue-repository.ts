import { sql, type DatabaseExecutor } from '@agentrail/db';

/**
 * The agent and model catalogues.
 *
 * These two tables carry no tenancy columns: they are platform configuration,
 * identical for every workspace, and the database design records that as a
 * deliberate exception so it is reviewed rather than discovered. The rows are
 * read at launch to prove the agent model is real, and the run then freezes
 * the strings; after that, the claim reads an agent's row only
 * for where to fetch the image whose digest the run froze.
 */

/**
 * An agent model and its agent, both undeleted: what a launch freezes. A
 * deleted agent or model explains history and launches nothing.
 */
export function findSelectableAgentModel(
  executor: DatabaseExecutor,
  agentModelId: string,
) {
  return executor
    .selectFrom('simulation_agent_models')
    .innerJoin(
      'simulation_agents',
      'simulation_agents.id',
      'simulation_agent_models.agent_id',
    )
    .select([
      'simulation_agent_models.id',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
      'simulation_agents.id as agent_id',
      'simulation_agents.name as agent_name',
      'simulation_agents.image_digest as agent_image_digest',
    ])
    .where('simulation_agent_models.id', '=', agentModelId)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .where('simulation_agents.deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Where each agent's image is fetched from, for agents runs have already
 * frozen.
 *
 * **This is a locator, not part of the run's identity.** The run froze
 * `agent_image_digest`, and a digest is content-addressed: whatever repository
 * name it is fetched through, `<reference>@<digest>` resolves to the same
 * bytes or to nothing at all. So reading the reference at dispatch cannot
 * rewrite what a run claims it used, which is the thing freezing exists to
 * prevent. Moving the images to another registry would leave old digests
 * unfetchable, and a run that cannot fetch its image ends with Docker's own
 * words rather than quietly running something else.
 *
 * Read in its own statement rather than joined into the claim: a join under
 * `for update` locks the joined rows too, and every claim in the system would
 * then serialize behind the same handful of agent rows.
 */
export function findAgentImageReferences(
  executor: DatabaseExecutor,
  agentIds: readonly string[],
) {
  return executor
    .selectFrom('simulation_agents')
    .select(['id', 'image_reference'])
    .where('id', 'in', agentIds)
    .execute();
}

export interface AgentUpsert {
  readonly name: string;
  readonly displayName: string;
  readonly imageReference: string;
  readonly imageDigest: string;
  readonly now: Date;
}

/**
 * Register an agent, or bring an existing one up to date.
 *
 * **Rebuilding an image updates the row in place.** The digest changes and
 * every existing run is unaffected, because each froze its own. A version row
 * per build would answer "what was current last March" -- a question the runs
 * themselves already answer for the runs that matter.
 *
 * Re-registering also clears a soft delete, because registering an agent and
 * reviving one are the same intent expressed twice.
 */
export function upsertAgent(executor: DatabaseExecutor, input: AgentUpsert) {
  return executor
    .insertInto('simulation_agents')
    .values({
      name: input.name,
      display_name: input.displayName,
      image_reference: input.imageReference,
      image_digest: input.imageDigest,
      deleted_at: null,
      deleted_by: null,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.column('name').doUpdateSet({
        display_name: input.displayName,
        image_reference: input.imageReference,
        image_digest: input.imageDigest,
        deleted_at: null,
        deleted_by: null,
        updated_at: input.now,
      }),
    )
    .returning(['id', 'name', 'image_reference', 'image_digest'])
    .executeTakeFirstOrThrow();
}

export interface AgentModelUpsert {
  readonly agentId: string;
  readonly provider: string;
  readonly model: string;
  readonly displayName: string;
  readonly now: Date;
}

/** One statement for every model behind an agent. */
export function upsertAgentModels(
  executor: DatabaseExecutor,
  rows: readonly AgentModelUpsert[],
) {
  return executor
    .insertInto('simulation_agent_models')
    .values(
      rows.map((row) => ({
        agent_id: row.agentId,
        provider: row.provider,
        model: row.model,
        display_name: row.displayName,
        deleted_at: null,
        deleted_by: null,
        created_at: row.now,
        updated_at: row.now,
      })),
    )
    .onConflict((conflict) =>
      conflict.columns(['agent_id', 'model']).doUpdateSet((eb) => ({
        provider: eb.ref('excluded.provider'),
        display_name: eb.ref('excluded.display_name'),
        deleted_at: null,
        deleted_by: null,
        updated_at: eb.ref('excluded.updated_at'),
      })),
    )
    .returning(['id', 'provider', 'model'])
    .execute();
}

/**
 * The agent's live models a registration of `listed` would retire, read
 * before anything is written. None for an agent not registered yet.
 */
export function findUnlistedAgentModels(
  executor: DatabaseExecutor,
  input: { readonly agentName: string; readonly listed: readonly string[] },
) {
  return executor
    .selectFrom('simulation_agent_models')
    .innerJoin(
      'simulation_agents',
      'simulation_agents.id',
      'simulation_agent_models.agent_id',
    )
    .select([
      'simulation_agent_models.id',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
    ])
    .where('simulation_agents.name', '=', input.agentName)
    .where('simulation_agent_models.model', 'not in', input.listed)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .orderBy('simulation_agent_models.model')
    .execute();
}

/**
 * Whether any scenario links one of these models. Across tenants, keyed by
 * the catalogue's own ids (`agentrail/packages/db/AGENTS.md`).
 */
export async function agentModelsInUse(
  executor: DatabaseExecutor,
  agentModelIds: readonly string[],
) {
  const row = await executor
    .selectNoFrom((eb) =>
      eb
        .exists(
          eb
            .selectFrom('scenario_agent_models')
            .select(sql`1`.as('linked'))
            .where('agent_model_id', 'in', agentModelIds),
        )
        .as('used'),
    )
    .executeTakeFirstOrThrow();
  return row.used;
}

/**
 * Retire the agent's models that its registration no longer lists: the list
 * registered with an agent is the whole of it. A retired model is no longer
 * offered or launched; the runs that used it keep reading as they were.
 */
export function retireUnlistedAgentModels(
  executor: DatabaseExecutor,
  input: {
    readonly agentId: string;
    readonly listed: readonly string[];
    readonly fields: { deleted_at: Date; deleted_by: null; updated_at: Date };
  },
) {
  return executor
    .updateTable('simulation_agent_models')
    .set(input.fields)
    .where('agent_id', '=', input.agentId)
    .where('model', 'not in', input.listed)
    .where('deleted_at', 'is', null)
    .returning(['id', 'provider', 'model'])
    .execute();
}

/**
 * Point every scenario linked to a retired model at its replacement: the
 * replacement is linked where the scenario does not have it already, and the
 * retired links go. Returns the scenarios that were moved.
 *
 * Across tenants, keyed by the catalogue's own ids (`agentrail/packages/db/AGENTS.md`).
 * A moved link keeps who linked the model it replaces: nobody chose the
 * replacement.
 */
export async function moveAgentModelLinks(
  executor: DatabaseExecutor,
  input: {
    readonly from: readonly string[];
    readonly to: string;
    readonly now: Date;
  },
) {
  await executor
    .insertInto('scenario_agent_models')
    .columns([
      'org_id',
      'workspace_id',
      'scenario_id',
      'agent_model_id',
      'created_by',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('scenario_agent_models')
        .distinctOn(['org_id', 'workspace_id', 'scenario_id'])
        .select((inner) => [
          'org_id',
          'workspace_id',
          'scenario_id',
          inner.val(input.to).as('agent_model_id'),
          'created_by',
          inner.val(input.now).as('created_at'),
        ])
        .where('agent_model_id', 'in', input.from),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'scenario_id', 'agent_model_id'])
        .doNothing(),
    )
    .execute();
  return executor
    .deleteFrom('scenario_agent_models')
    .where('agent_model_id', 'in', input.from)
    .returning(['org_id', 'workspace_id', 'scenario_id'])
    .execute();
}

/**
 * Every list query is bounded. The catalogue is a handful of agents and
 * models, so this is far above anything it holds, and `list` says when it
 * is reached rather than dropping rows without a word.
 */
export const CATALOGUE_LIST_LIMIT = 1_000;

/**
 * Every pair that can be launched now, for a picker: an undeleted model of an
 * undeleted agent. Bounded like every list, far above what the catalogue holds.
 */
export function listSelectableAgentModels(executor: DatabaseExecutor) {
  return (
    executor
      .selectFrom('simulation_agent_models as model')
      .innerJoin('simulation_agents as agent', 'agent.id', 'model.agent_id')
      .select([
        'model.id as id',
        'agent.name as agent',
        'agent.display_name as agent_display_name',
        'model.provider as provider',
        'model.model as model',
        'model.display_name as model_display_name',
      ])
      .where('agent.deleted_at', 'is', null)
      .where('model.deleted_at', 'is', null)
      // The do-nothing agent runs only gates and baselines, never a scenario.
      .where('model.provider', '<>', 'none')
      .orderBy('agent.name')
      .orderBy('model.model')
      .limit(CATALOGUE_LIST_LIMIT)
      .execute()
  );
}

/** What is registered right now, for an operator who wants to look. */
export function listCatalogue(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_agents')
    .leftJoin(
      'simulation_agent_models',
      'simulation_agent_models.agent_id',
      'simulation_agents.id',
    )
    .select([
      'simulation_agents.name as agent',
      'simulation_agents.image_reference as image_reference',
      'simulation_agents.image_digest as image_digest',
      'simulation_agents.deleted_at as agent_deleted_at',
      'simulation_agent_models.provider as provider',
      'simulation_agent_models.model as model',
      'simulation_agent_models.deleted_at as model_deleted_at',
    ])
    .orderBy('simulation_agents.name')
    .orderBy('simulation_agent_models.model')
    .limit(CATALOGUE_LIST_LIMIT)
    .execute();
}

/**
 * Registrations one at a time, until the transaction ends: two of them could
 * otherwise both read an image as new, or both make the baseline tenant.
 * Registering happens at deploy, so nobody else waits on it.
 */
export async function lockRegistrations(
  executor: DatabaseExecutor,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended('simulation-agent-registration', 0))`.execute(
    executor,
  );
}

/** Where an agent's image is and its digest now; none if never registered. */
export function findAgentImage(executor: DatabaseExecutor, name: string) {
  return executor
    .selectFrom('simulation_agents')
    .select(['image_reference', 'image_digest'])
    .where('name', '=', name)
    .executeTakeFirst();
}

/** The image an agent is registered with now; none for one never registered. */
export function findAgentDigest(executor: DatabaseExecutor, name: string) {
  return executor
    .selectFrom('simulation_agents')
    .select('image_digest')
    .where('name', '=', name)
    .executeTakeFirst();
}
