import type { SimulationAnalyticsMetric } from '@agentrail/contracts';
import {
  CHOICES,
  gotItDoneSpec,
  HEAD_TO_HEAD,
  JOB_PROGRESS,
  PRODUCT_PROGRESS,
  REACH,
  SURFACES,
} from './metric-specs.js';
import type { RateSpec } from './rate-repository.js';

export const PUBLIC_METRICS: readonly {
  half: 'preference' | 'experience';
  metric: SimulationAnalyticsMetric['metric'];
  spec: RateSpec;
}[] = [
  { half: 'experience', metric: 'got_it_done', spec: gotItDoneSpec() },
  { half: 'experience', metric: 'reach', spec: REACH },
  { half: 'experience', metric: 'step', spec: JOB_PROGRESS },
  ...SURFACES.map((spec) => ({
    half: 'experience' as const,
    metric: spec.key,
    spec,
  })),
  ...PRODUCT_PROGRESS.map((spec) => ({
    half: 'preference' as const,
    metric: spec.key,
    spec,
  })),
  { half: 'preference', metric: 'choice', spec: CHOICES },
  { half: 'preference', metric: 'result', spec: HEAD_TO_HEAD },
];
/** Completion and chosen have every breakdown. Head-to-head also breaks down by pair. */
export function dimensionsOf(
  metric: SimulationAnalyticsMetric['metric'],
): readonly SimulationAnalyticsMetric['dimension'][] {
  if (metric === 'result') return ['total', 'agent_model'];
  return metric === 'chosen' || metric === 'got_it_done'
    ? ['total', 'workflow', 'scenario', 'agent_model', 'product']
    : ['total'];
}

export function dimensionSpec(
  spec: RateSpec,
  dimension: SimulationAnalyticsMetric['dimension'],
): RateSpec {
  return {
    ...spec,
    key: `${dimension}:${spec.key}`,
    base: spec.key,
    ...(dimension === 'total' ? {} : { runGroup: dimension }),
  };
}
