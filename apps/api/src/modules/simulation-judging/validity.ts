import type {
  SimulationAskType,
  SimulationRunValidity,
} from '@agentrail/contracts';
import { sql } from '@agentrail/db';
import type {
  ScenarioKind,
  SimulationRunEnding,
  SimulationRunKind,
} from '@agentrail/db';

export function runValidityOf(run: {
  readonly run_kind: SimulationRunKind;
  readonly ending: SimulationRunEnding | null;
  readonly ended_by_provider_refusal: boolean;
  readonly ended_by_provider_credit: boolean;
  readonly ended_by_persona_failure: boolean;
  readonly never_reached_model: boolean;
}): SimulationRunValidity {
  if (run.run_kind === 'baseline') return 'excluded_baseline';
  if (run.ended_by_provider_refusal) return 'excluded_provider_refusal';
  if (run.ended_by_provider_credit) return 'excluded_provider_credit';
  if (run.ended_by_persona_failure) return 'excluded_persona_failure';
  if (run.ending === 'could_not_start') return 'excluded_infra';
  if (run.never_reached_model) return 'excluded_never_reached_model';
  return 'valid';
}

export const isJobAsk = sql<boolean>`(
  simulation_runs.run_kind = 'gate'
  or (simulation_runs.scenario_kind is not distinct from 'named'
    and simulation_runs.workflow_version_id is not null)
)`;

export function askTypeOf(run: {
  readonly is_job_ask: boolean;
  readonly scenario_kind: ScenarioKind | null;
  readonly judge_instructions?: string | null;
}): SimulationAskType {
  if (
    run.is_job_ask ||
    (run.scenario_kind === 'named' && run.judge_instructions != null)
  )
    return 'job';
  if (run.scenario_kind === 'head_to_head' || run.scenario_kind === 'not_named')
    return 'comparison';
  return 'info';
}

const SKIP_REASONS: Record<Exclude<SimulationRunValidity, 'valid'>, string> = {
  excluded_baseline: 'the run is a baseline run',
  excluded_provider_credit: "the AI model provider refused the run's requests",
  excluded_provider_refusal: "the AI model provider refused the run's requests",
  excluded_persona_failure: 'the simulated user could not answer the agent',
  excluded_infra: 'the run has not ended having started',
  excluded_never_reached_model: 'the run never reached its AI model',
};

export function skipReasonOf(
  validity: Exclude<SimulationRunValidity, 'valid'>,
) {
  return SKIP_REASONS[validity];
}
