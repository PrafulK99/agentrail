import type { DatabaseExecutor } from '@agentrail/db';

import { DEFAULT_AGENT_MODELS } from './prompt-run-defaults.js';

/**
 * What this module offers a sibling whose records link agent/models. Each
 * function takes the caller's executor, so the read joins the caller's
 * transaction. It imports no other module, which keeps the dependency
 * one-directional.
 *
 * The catalogue is platform data with no tenant (`agentrail/packages/db/AGENTS.md`).
 */

/**
 * The default set as the pairs registered in this environment right now. A
 * default pair nobody has registered here has no row to link, so it cannot
 * be part of the set.
 */
export async function findDefaultAgentModelIds(
  executor: DatabaseExecutor,
): Promise<readonly string[]> {
  const rows = await executor
    .selectFrom('simulation_agent_models as model')
    .innerJoin('simulation_agents as agent', 'agent.id', 'model.agent_id')
    .select('model.id')
    .where('model.deleted_at', 'is', null)
    .where('agent.deleted_at', 'is', null)
    .where((eb) =>
      eb.or(
        DEFAULT_AGENT_MODELS.map((pair) =>
          eb.and([
            eb('agent.name', '=', pair.agent),
            eb('model.model', '=', pair.model),
          ]),
        ),
      ),
    )
    .orderBy('agent.name')
    .orderBy('model.model')
    .execute();
  return rows.map((row) => row.id);
}
