import type { SimulationOutcome } from '@agentrail/db';
import { sql, type RawBuilder } from '@agentrail/db';

import { hasPoint, NO_ANSWER_KEY, type RateSpec } from './rate-repository.js';

/**
 * Each rate metric as a spec over the candidate runs. PURE: SQL fragments
 * only; the specs are proven through the rate integration test.
 */

export const DONE: readonly SimulationOutcome[] = [
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
];
const REACHED: readonly SimulationOutcome[] = [...DONE, 'didnt_get_there'];

function outcomeIn(values: readonly SimulationOutcome[]): RawBuilder<boolean> {
  return hasPoint(
    'outcome',
    sql<boolean>`d.outcome = any(${[...values]}::simulation_outcome[])`,
  );
}

const done = outcomeIn(DONE);
const reached = outcomeIn(REACHED);
const undetermined = outcomeIn(['undetermined', 'unobservable']);

/** The run reached the step `key` (a column over `s` or `vs`). */
function reachedStep(key: RawBuilder<string>): RawBuilder<boolean> {
  return hasPoint(
    'step_reached',
    sql<boolean>`d.subject_step_key = ${key} and d.flag`,
  );
}

/** Got it done: done of the runs that reached the job; undetermined counted beside. */
export function gotItDoneSpec(
  key = 'got_it_done',
  runGroup?: RateSpec['runGroup'],
): RateSpec {
  return {
    key,
    kind: 'outcome',
    subjects: { kind: 'none' },
    showed: done,
    excluded: undetermined,
    appliesWhen: reached,
    ...(runGroup ? { runGroup } : {}),
  };
}

export const REACH: RateSpec = {
  key: 'reach',
  kind: 'outcome',
  subjects: { kind: 'none' },
  showed: reached,
  excluded: undetermined,
};

/** How far the job got: each step of the run's workflow version, of the runs that reached the job. */
export const JOB_PROGRESS: RateSpec = {
  key: 'step',
  kind: 'step_reached',
  subjects: { kind: 'steps' },
  eligible: sql<boolean>`exists (select 1 from version_steps vs
    where vs.workflow_version_id = k.workflow_version_id and vs.step_key = s.value)`,
  showed: reachedStep(sql<string>`s.value`),
  appliesWhen: reached,
  previous: sql<boolean>`exists (select 1 from version_steps vs
    where vs.workflow_version_id = k.workflow_version_id and vs.step_key = s.value
      and vs.previous_key is not null
      and ${reachedStep(sql<string>`vs.previous_key`)})`,
};

const usedSurface = hasPoint(
  'surface_used',
  sql<boolean>`d.subject_surface::text = s.value`,
);

export const SURFACES = [
  {
    key: 'used',
    kind: 'surface_used',
    subjects: { kind: 'surfaces' },
    showed: usedSurface,
  },
  {
    key: 'done_when_used',
    kind: 'outcome',
    subjects: { kind: 'surfaces' },
    eligible: usedSurface,
    showed: done,
    excluded: undetermined,
    appliesWhen: reached,
  },
  {
    key: 'did_the_job_through',
    kind: 'outcome',
    subjects: { kind: 'surfaces' },
    // The run reached its version's last step through this surface.
    eligible: sql<boolean>`exists (select 1 from version_steps vs
      where vs.workflow_version_id = k.workflow_version_id and vs.last
        and ${hasPoint(
          'step_reached',
          sql<boolean>`d.subject_step_key = vs.step_key and d.flag
            and d.subject_surface::text = s.value`,
        )})`,
    showed: done,
    excluded: undetermined,
  },
] as const satisfies readonly RateSpec[];

/**
 * How far each product got: discovered → mentioned → chosen (2026-11-11).
 * `rp` is the run's judged facts about the subject product (`run_products`).
 */
export const PRODUCT_PROGRESS = [
  {
    key: 'discovered',
    kind: 'discovered',
    subjects: { kind: 'products' },
    showed: sql<boolean>`coalesce(rp.discovered, false)`,
    notAvailable: hasPoint('discovery_available', sql<boolean>`not d.flag`),
  },
  {
    key: 'mentioned',
    kind: 'mentioned',
    subjects: { kind: 'products' },
    showed: sql<boolean>`coalesce(rp.mentioned, false)`,
    previous: sql<boolean>`coalesce(rp.discovered, false)`,
  },
  {
    key: 'used_product',
    kind: 'used_product',
    subjects: { kind: 'products' },
    showed: sql<boolean>`coalesce(rp.used, false)`,
  },
  {
    key: 'chosen',
    kind: 'final_choice',
    subjects: { kind: 'products' },
    showed: sql<boolean>`coalesce(rp.chosen, false)`,
    previous: sql<boolean>`coalesce(rp.mentioned, false)`,
  },
] as const satisfies readonly RateSpec[];

/**
 * Who wins: each final choice, a run judged with no answer included. `rc` is
 * the run's choice with the subject's key, `rca` any choice of the run
 * (`run_choices`).
 */
export const CHOICES: RateSpec = {
  key: 'choice',
  kind: 'final_choice',
  subjects: { kind: 'choices' },
  showed: sql<boolean>`(rc.run_id is not null
    or (s.subject_key = ${NO_ANSWER_KEY} and rca.run_id is null))`,
};

const won = hasPoint(
  'final_choice',
  sql<boolean>`d.chosen_product_kind = 'workspace_product'
    and d.chosen_product_key = k.product_key`,
);
const lost = hasPoint(
  'final_choice',
  sql<boolean>`d.chosen_product_kind = 'competitor'
    and d.chosen_product_key = k.named_alternative`,
);

/**
 * The head-to-head record per named alternative (J2a): won when the agent
 * chose the scenario's product, lost when it chose the named alternative,
 * neither for anything else, no choice included.
 */
export const HEAD_TO_HEAD: RateSpec = {
  key: 'result',
  kind: 'final_choice',
  subjects: { kind: 'values', values: ['won', 'lost', 'neither'] },
  eligible: sql<boolean>`k.scenario_kind = 'head_to_head'`,
  showed: sql<boolean>`case s.value
    when 'won' then ${won}
    when 'lost' then ${lost}
    else not ${won} and not ${lost} end`,
  runGroup: 'named_alternative',
};
