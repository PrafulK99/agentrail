'use client';

import { useState } from 'react';
import {
  useAnalyticsContext,
  useCompetitorComparison,
} from '../../api/simulation-analytics/queries';
import {
  COHORTS,
  agentPairs,
  rangeWindow,
  readAgentModels,
  type AnalyticsRange,
} from './filters';
import {
  activeBrands,
  reasonsOf,
  type FunnelSort,
} from './competitor-scoreboard';

/** The agents, scenario kind and product the link asks for, where this workspace has them. */
function readFilters(
  params: URLSearchParams,
  pairs: readonly { id: string; agent: string }[],
  products: readonly { key: string }[],
) {
  const requested = readAgentModels(params);
  const requestedProduct = params.get('product');
  return {
    selected: agentPairs(pairs)
      .filter((pair) => requested.includes(pair.id))
      .map((pair) => pair.id),
    cohort: COHORTS.find((one) => one === params.get('cohort')),
    product: products.find((one) => one.key === requestedProduct)?.key,
  };
}

/**
 * Whether the link's agents and product are checked: a link naming either
 * waits for this range's own context, so a cold link never reads every
 * product first.
 */
function linkChecked(
  params: URLSearchParams,
  context: { data: unknown; isPlaceholderData: boolean },
) {
  if (!params.has('pair') && !params.has('product')) return true;
  return context.data !== undefined && !context.isPlaceholderData;
}

/** Whether the comparison is on its way: with the link unchecked because the context failed, it never will be. */
function comparisonLoading(
  pending: boolean,
  linkIsChecked: boolean,
  contextFailed: boolean,
) {
  return pending && (linkIsChecked || !contextFailed);
}

/**
 * Competitors' state: the shared range and agents, and the scenario kind and
 * product from the link; one comparison read for them.
 */
export function useCompetitorWorkspace(
  range: AnalyticsRange,
  now: Date,
  params: URLSearchParams,
) {
  const [showInactive, setShowInactive] = useState(false);
  const [sort, setSort] = useState<FunnelSort>('chosen');
  const { from, to, interval } = rangeWindow(range, now);
  const context = useAnalyticsContext({
    from,
    to,
    interval,
    mcpSetting: 'found',
  });
  const products = (context.data?.products ?? []).filter(
    (product) => product.kind === 'workspace_product',
  );
  const { selected, cohort, product } = readFilters(
    params,
    context.data?.pairs ?? [],
    products,
  );
  const filtersResolved = linkChecked(params, context);
  const report = useCompetitorComparison(
    {
      from,
      to,
      ...(selected.length > 0 ? { agentModelId: selected.join(',') } : {}),
      ...(cohort ? { cohort } : {}),
      ...(product ? { productKey: product } : {}),
    },
    filtersResolved,
  );
  const first = report.data?.pages[0];
  const brands = first?.brands ?? [];
  const { shown, hidden } = activeBrands(brands, showInactive);
  return {
    from,
    to,
    context,
    report,
    loading: comparisonLoading(
      report.isPending,
      filtersResolved,
      context.isError,
    ),
    first,
    brands,
    shown,
    hidden,
    showInactive,
    setShowInactive,
    sort,
    setSort,
    reasons: reasonsOf(report.data?.pages ?? []),
  };
}
