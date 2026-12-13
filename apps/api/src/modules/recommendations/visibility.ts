import { sql } from '@agentrail/db';

import { RUNS_TO_RAISE } from './status.js';

const REQUEST_PATH = sql`regexp_replace(regexp_replace(recommendations.place, '^[A-Z]+ [^ /]*', ''), '[?#].*$', '')`;

/**
 * Mirrors `observe.ts:eligibleFailure` so legacy `use`/`sign_up` rows on
 * excluded auth/access paths do not linger on customer surfaces.
 */
const ELIGIBLE_USE_PLACE = sql<boolean>`(
  recommendations.place !~ '^[A-Z]+ ([^ /]+)?/'
  or (
    ${REQUEST_PATH} !~* '(^|/)oauth2?/register(/|$)'
    and (
      ${REQUEST_PATH} ~* '(^|/)(sign[-_]?up|register)(/|$)'
      or ${REQUEST_PATH} !~* '(^|/)(auth|oauth2?|login|log-in|sign-?in|otp|verify[-_]email|email[-_]verification|(email|device)/(verify|poll)|device[-_]poll|auth[-_]with[-_][^/]+)(/|$)'
    )
  )
)`;

const NOT_DISMISSED = sql<boolean>`coalesce((recommendations.last_pass->>'dismissed')::boolean, false) = false`;

const INVALIDATED_OBSERVATION = sql<boolean>`exists (
  select 1
  from simulation_judging_passes p
  where p.org_id = recommendations.org_id
    and p.workspace_id = recommendations.workspace_id
    and p.run_id = (obs->>'runId')::uuid
    and p.is_current
    and p.state = 'judged'
    and not exists (
      select 1
      from simulation_data_points dp
      where dp.org_id = p.org_id
        and dp.workspace_id = p.workspace_id
        and dp.run_id = p.run_id
        and dp.is_current
        and dp.kind = 'failure_kind'
        and dp.subject_step_seq = (obs->>'seq')::int
        and dp.failure_kind not in ('not_a_problem', 'missing_credentials')
        and coalesce(dp.response_status, 0) <> 401
    )
)`;

/**
 * A failure-backed `use`/`sign_up` recommendation stays shown unless re-judging
 * invalidated one or more of its stored observations and left fewer than
 * `RUNS_TO_RAISE` valid runs. Wall-only rows (`reply` null) are unaffected.
 */
const STILL_BACKED_BY_FAILURES = sql<boolean>`(
  recommendations.last_pass->'reply' is null
  or jsonb_typeof(recommendations.last_pass->'reply') = 'null'
  or not exists (
    select 1
    from jsonb_array_elements(recommendations.observations) obs
    where ${INVALIDATED_OBSERVATION}
  )
  or (
    select count(distinct (obs->>'runId')::uuid)
    from jsonb_array_elements(recommendations.observations) obs
    where not (${INVALIDATED_OBSERVATION})
  ) >= ${RUNS_TO_RAISE}
)`;

/** Find and Choose rows need proof; Use/Sign-up rows must still have an eligible place, valid failure evidence, and not be dismissed by triage. */
export const SHOWN = sql<boolean>`(
  ${NOT_DISMISSED}
  and (
    (stage in ('find', 'choose') and truth->>'verdict' = 'proven')
    or (stage not in ('find', 'choose') and ${ELIGIBLE_USE_PLACE} and ${STILL_BACKED_BY_FAILURES})
  )
)`;

export const LIVE_RECOMMENDATION_SCENARIO = sql<boolean>`(
  recommendations.scenario_id is null or exists (
    select 1 from scenarios s
    where s.org_id = recommendations.org_id
      and s.workspace_id = recommendations.workspace_id
      and s.id = recommendations.scenario_id
      and s.deleted_at is null
  ))`;
