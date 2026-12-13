import { sql, type DatabaseExecutor } from '@agentrail/db';

type BrandScope = {
  readonly orgId: string;
  readonly workspaceId: string;
};

type AnalyticsBrand = {
  readonly kind: 'workspace_product' | 'competitor';
  readonly key: string;
  readonly name: string | null;
  readonly archived: boolean;
};

/** A live name wins; the latest deleted name still identifies a historical brand. */
export function analyticsBrands(scope: BrandScope) {
  return sql<AnalyticsBrand>`
    with brands as materialized (
      select id, org_id, workspace_id, kind, key
      from brand_entities
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and kind in ('product', 'competitor')
    ),
    facts as materialized (
      select f.entity_id, f.attribute, f.status, f.value, f.status_changed_at, f.created_at, f.id
      from brand_facts f
      join brands b on b.org_id = f.org_id and b.workspace_id = f.workspace_id
        and b.id = f.entity_id
      where f.attribute = 'name' or f.status = 'live'
    ),
    names as (
      select distinct on (entity_id) entity_id, value->>'text' as name
      from facts
      where attribute = 'name'
      order by entity_id, (status = 'live') desc,
        case when status <> 'live' then status_changed_at end desc,
        case when status <> 'live' then created_at end desc,
        created_at asc, id asc
    ),
    active as (
      select b.id as entity_id
      from brands b join facts f on f.entity_id = b.id
      where f.status = 'live'
        and (b.kind = 'product' or f.attribute = 'competes_with')
      union
      select b.id
      from brands b
      join brand_facts f on f.org_id = b.org_id and f.workspace_id = b.workspace_id
        and f.value_entity_id = b.id
      where b.kind = 'product' and f.attribute = 'belongs_to' and f.status = 'live'
    )
    select case b.kind when 'product' then 'workspace_product' else 'competitor' end as kind,
      b.key, n.name, a.entity_id is null as archived
    from brands b
    left join names n on n.entity_id = b.id
    left join active a on a.entity_id = b.id
  `;
}

export async function readAnalyticsBrands(
  executor: DatabaseExecutor,
  scope: BrandScope,
) {
  const { rows } = await sql<AnalyticsBrand>`
    select * from (${analyticsBrands(scope)}) b order by b.kind desc, b.key
  `.execute(executor);
  return rows;
}
