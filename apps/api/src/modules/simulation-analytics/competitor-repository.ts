import { sql, type DatabaseExecutor } from '@agentrail/db';
import type { z } from 'zod';

import type { simulationCompetitorComparisonSchema } from '@agentrail/contracts';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import { KIND_VERSIONS } from '../simulation-judging/catalogue.js';
import { analyticsBrands } from './brand-repository.js';
import {
  rateRelations,
  seriesRuns,
  type RunFilter,
} from './rate-repository.js';

type Comparison = z.infer<typeof simulationCompetitorComparisonSchema>;
type Brand = Pick<
  Comparison['brands'][number],
  'kind' | 'key' | 'name' | 'archived'
>;
type Count = { readonly count: number; readonly runs: number };
type Funnel = Comparison['brands'][number]['funnel'];
type Quote = Comparison['reasons'][number]['quotes'][number] & {
  readonly competitorKey: string;
};

export async function readCompetitorComparison(
  executor: DatabaseExecutor,
  filter: RunFilter,
  page: {
    readonly limit: number;
    readonly competitorKey: string | undefined;
    readonly cursor: TimestampIdCursor | undefined;
  },
) {
  const { cursor, competitorKey } = page;
  const result = await sql<{
    readonly granularity: Comparison['granularity'];
    readonly funnel: (Brand & {
      readonly stages: Record<keyof Funnel, Count>;
    })[];
    readonly rivals: Record<keyof Funnel, Count>;
    readonly timeline: {
      readonly chosen: Count;
      readonly discovered: Count;
      readonly kind: Brand['kind'];
      readonly key: string;
      readonly period: string;
    }[];
    readonly head_to_head: Comparison['headToHead'];
    readonly quotes: Quote[];
  }>`
    with ${seriesRuns(filter, 'counted_only')}, ${rateRelations(filter)},
    runs as materialized (
      select * from series_runs where in_current_series
    ),
    coverage as materialized (
      select c.run_id, c.kind
      from runs r
      join simulation_data_point_coverage c using (org_id, workspace_id, run_id)
      where c.is_current and c.outcome = 'judged' and c.version =
        case c.kind
          when 'discovered' then ${KIND_VERSIONS.discovered}::int
          when 'visited_docs' then ${KIND_VERSIONS.visited_docs}::int
          when 'mentioned' then ${KIND_VERSIONS.mentioned}::int
          when 'used_product' then ${KIND_VERSIONS.used_product}::int
          when 'final_choice' then ${KIND_VERSIONS.final_choice}::int
          when 'reason_against' then ${KIND_VERSIONS.reason_against}::int
        end
    ),
    vault_brands as materialized (${analyticsBrands(filter)}),
    brand_keys as (
      select kind, key from vault_brands
      union
      select p.product_kind, p.product_key
      from run_products p join runs r using (run_id)
      where p.product_kind in ('workspace_product', 'competitor')
      union
      select 'workspace_product', product_key from runs where product_key is not null
      union
      select 'competitor', named_alternative from runs where named_alternative is not null
    ),
    brands as (
      select b.kind, b.key, v.name, coalesce(v.archived, true) as archived
      from brand_keys b
      left join vault_brands v using (kind, key)
    ),
    granularity as (
      select case when max(r.ended_at) - min(r.ended_at) >= interval '14 days'
        then 'week' else 'day' end as value
      from runs r join coverage c using (run_id) where c.kind = 'final_choice'
    ),
    stages(kind, label) as (
      values ('discovered', 'discovered'), ('visited_docs', 'visitedDocs'),
        ('mentioned', 'mentioned'), ('used_product', 'usedInCode'), ('final_choice', 'chosen')
    ),
    eligible_coverage as (
      select c.*
      from coverage c join runs r using (run_id)
      where c.kind <> 'discovered' or not exists (
        select 1 from simulation_data_points d
        join simulation_data_point_coverage dc
          on dc.org_id = d.org_id and dc.workspace_id = d.workspace_id
          and dc.run_id = d.run_id and dc.pass_id = d.pass_id and dc.kind = d.kind
        where d.org_id = r.org_id and d.workspace_id = r.workspace_id
          and d.run_id = r.run_id and d.kind = 'discovery_available'
          and d.is_current and not d.flag and dc.is_current and dc.outcome = 'judged'
          and dc.version = ${KIND_VERSIONS.discovery_available}
      )
    ),
    denominators as (
      select kind::text as kind, count(*)::int as n from eligible_coverage group by kind
    ),
    counts as (
      select p.product_kind, p.product_key, c.kind::text, count(*)::int as n
      from eligible_coverage c join run_products p using (run_id)
      where case c.kind
        when 'discovered' then p.discovered
        when 'visited_docs' then p.visited_docs
        when 'mentioned' then p.mentioned
        when 'used_product' then p.used
        when 'final_choice' then p.chosen
        else false end
      group by p.product_kind, p.product_key, c.kind
    ),
    funnel as (
      select b.kind, b.key, b.name, b.archived, jsonb_object_agg(
        s.label, jsonb_build_object('count', coalesce(n.n, 0), 'runs', coalesce(d.n, 0))
      ) as stages
      from brands b cross join stages s
      left join counts n on n.product_kind = b.kind and n.product_key = b.key and n.kind = s.kind
      left join denominators d on d.kind = s.kind
      group by b.kind, b.key, b.name, b.archived
    ),
    rival_counts as (
      select s.label, coalesce(sum(n.n), 0) as count, coalesce(sum(d.n), 0) as runs
      from stages s
      left join brands b on b.kind = 'competitor'
      left join counts n on n.product_kind = b.kind and n.product_key = b.key and n.kind = s.kind
      left join denominators d on d.kind = s.kind and b.key is not null
      group by s.label
    ),
    choices as (
      select r.run_id, r.product_key, r.named_alternative, r.scenario_kind, r.ended_at,
        date_trunc(g.value, r.ended_at, 'UTC') as period
      from runs r join coverage c using (run_id) cross join granularity g
      where c.kind = 'final_choice'
    ),
    choice_periods as (
      select period, count(*)::int as runs from choices group by period
    ),
    period_wins as (
      select p.product_kind, p.product_key, c.period, count(*)::int as count
      from choices c join run_products p on p.run_id = c.run_id and p.chosen
      group by p.product_kind, p.product_key, c.period
    ),
    discoveries as (
      select r.run_id, date_trunc(g.value, r.ended_at, 'UTC') as period
      from runs r join eligible_coverage c using (run_id) cross join granularity g
      where c.kind = 'discovered'
    ),
    discovery_periods as (
      select period, count(*)::int as runs from discoveries group by period
    ),
    period_discoveries as (
      select p.product_kind, p.product_key, d.period, count(*)::int as count
      from discoveries d join run_products p on p.run_id = d.run_id and p.discovered
      group by p.product_kind, p.product_key, d.period
    ),
    timeline as (
      select b.kind, b.key, cp.period,
        jsonb_build_object('count', coalesce(w.count, 0), 'runs', cp.runs) as chosen,
        jsonb_build_object('count', coalesce(d.count, 0), 'runs', coalesce(dp.runs, 0)) as discovered
      from choice_periods cp cross join brands b
      left join period_wins w on w.period = cp.period and w.product_kind = b.kind and w.product_key = b.key
      left join discovery_periods dp on dp.period = cp.period
      left join period_discoveries d on d.period = cp.period and d.product_kind = b.kind and d.product_key = b.key
    ),
    head_to_head as (
      select c.product_key as "productKey", c.named_alternative as "competitorKey",
        count(*) filter (where own.chosen)::int as won,
        count(*) filter (where alt.chosen)::int as lost,
        count(*) filter (where own.chosen is not true and alt.chosen is not true)::int as neither
      from choices c
      left join run_products own on own.run_id = c.run_id
        and own.product_kind = 'workspace_product' and own.product_key = c.product_key
      left join run_products alt on alt.run_id = c.run_id
        and alt.product_kind = 'competitor' and alt.product_key = c.named_alternative
      where c.scenario_kind = 'head_to_head' and c.named_alternative is not null
      group by c.product_key, c.named_alternative
    ),
    quote_page as (
      select p.product_key as "competitorKey", c.run_id as "runId",
        c.product_key as "productKey", c.ended_at as "endedAt",
        d.evidence_text as quote, d.evidence_seq as seq
      from choices c
      join run_products p on p.run_id = c.run_id and p.chosen and p.product_kind = 'competitor'
      join coverage cov on cov.run_id = c.run_id and cov.kind = 'reason_against'
      join simulation_data_points d on d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
        and d.run_id = c.run_id and d.is_current and d.kind = 'reason_against'
        and d.subject_product_kind = 'workspace_product' and d.subject_product_key = c.product_key
        and d.flag and d.evidence_text is not null
      where true
        ${competitorKey === undefined ? sql`` : sql`and p.product_key = ${competitorKey}`}
        ${cursor === undefined ? sql`` : sql`and (c.ended_at, c.run_id) < (${cursor.createdAt}, ${cursor.id}::uuid)`}
      order by c.ended_at desc, c.run_id desc
      limit ${page.limit + 1}
    )
    select g.value as granularity,
      coalesce((select jsonb_agg(f order by (f.kind = 'workspace_product') desc,
        case when f.kind = 'competitor' then (f.stages->'chosen'->>'count')::int end desc,
        case when f.kind = 'competitor' then (f.stages->'mentioned'->>'count')::int end desc,
        case when f.kind = 'competitor' then (f.stages->'discovered'->>'count')::int end desc, f.key)
        from funnel f), '[]') as funnel,
      (select jsonb_object_agg(label, jsonb_build_object('count', count, 'runs', runs))
        from rival_counts) as rivals,
      coalesce((select jsonb_agg(t order by t.period) from timeline t), '[]') as timeline,
      coalesce((select jsonb_agg(h order by h."productKey", h."competitorKey") from head_to_head h), '[]') as head_to_head,
      coalesce((select jsonb_agg(q order by q."endedAt" desc, q."runId" desc) from quote_page q), '[]') as quotes
    from granularity g
  `.execute(executor);
  return result.rows[0];
}
