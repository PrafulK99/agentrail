import { sql } from '@agentrail/db';

/**
 * Whether the AI model provider's refusal ended the run: it ended
 * `interrupted` and its attempt held a refusal from before it ended that no
 * completed call got past. Such a run says nothing about the agent, so it is
 * never judged. Reads the run's own attempt, by both predicates of the run's
 * row.
 */
export function endedByProviderRefusal(runTable = 'simulation_runs') {
  return sql<boolean>`coalesce(
  ${sql.ref(`${runTable}.ending`)} = 'interrupted' and exists (
    select 1 from simulation_executions refused
    where refused.org_id = ${sql.ref(`${runTable}.org_id`)}
      and refused.workspace_id = ${sql.ref(`${runTable}.workspace_id`)}
      and refused.id = ${sql.ref(`${runTable}.current_execution_id`)}
      and refused.provider_refused_at <= refused.ended_at
      and (
        refused.provider_answered_at is null
        or refused.provider_refused_at > refused.provider_answered_at
      )
  ),
  false
)`;
}

/**
 * Whether the run's simulated user failing ended it: a readiness gate's run
 * that ended `interrupted` with its attempt's persona having answered the
 * driver with a failure while it was open (`persona-failure.ts`, which only
 * a gate run's ending goes through). The agent was never answered, so the
 * run says nothing about the workflow and is never judged; the gate waiting
 * on it stays pending. Reads the run's own attempt, by both predicates of
 * the run's row.
 */
export const endedByPersonaFailure = sql<boolean>`coalesce(
  simulation_runs.run_kind = 'gate' and simulation_runs.ending = 'interrupted' and exists (
    select 1 from simulation_executions unanswered
    where unanswered.org_id = simulation_runs.org_id
      and unanswered.workspace_id = simulation_runs.workspace_id
      and unanswered.id = simulation_runs.current_execution_id
      and unanswered.persona_failed_at is not null
  ),
  false
)`;

/**
 * The run's agent asks a model, and its current attempt recorded no provider
 * call: it never reached the model, as a key the provider answers 401 leaves
 * it (the credential gateway reports no usage for such a call, and it is not
 * a refusal). Never judged: there is no answer of a model to read. The
 * do-nothing agent asks no model (`none`) and is judged, since a gate waits
 * on its run.
 */
export const neverReachedModel = sql<boolean>`(
  simulation_runs.model <> 'none' and not exists (
    select 1 from simulation_execution_usage used
    where used.org_id = simulation_runs.org_id
      and used.workspace_id = simulation_runs.workspace_id
      and used.execution_id = simulation_runs.current_execution_id
      and used.provider_calls > 0
  )
)`;
