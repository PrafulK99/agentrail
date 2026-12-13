import type {
  SimulationAnalyticsMetric,
  SimulationAnalyticsReport,
} from '@agentrail/contracts';

type Bands = SimulationAnalyticsReport['kpiBands'];

function band(share: number | null): Bands[keyof Bands] {
  if (share === null) return null;
  if (share < 0.2) return 'losing';
  if (share < 0.5) return 'light';
  if (share < 0.8) return 'winning';
  return 'strong';
}

export function simulationKpiBands(
  metrics: readonly (Pick<
    SimulationAnalyticsMetric,
    'metric' | 'dimension' | 'cohort' | 'subject' | 'productKind'
  > & {
    measure: Pick<SimulationAnalyticsMetric['measure'], 'pooled' | 'rate'>;
  })[],
  research: number | null,
): Bands {
  const total = metrics.filter((row) => row.dimension === 'total');
  const organic = total.filter(
    (row) => row.metric === 'chosen' && row.cohort === 'not_named',
  );
  const organicRuns = organic[0]?.measure.pooled.runs ?? 0;
  const ownChoices = organic.reduce(
    (sum, row) =>
      sum +
      (row.productKind === 'workspace_product' ? row.measure.pooled.showed : 0),
    0,
  );
  const matchups = total.filter(
    (row) =>
      row.metric === 'result' &&
      row.cohort === 'head_to_head' &&
      row.subject === 'won',
  );
  const wins = matchups.reduce(
    (sum, row) => sum + row.measure.pooled.showed,
    0,
  );
  const matchupsRun = matchups.reduce(
    (sum, row) => sum + row.measure.pooled.runs,
    0,
  );
  const completion = total.find(
    (row) => row.metric === 'got_it_done' && row.cohort === 'none',
  );
  return {
    researchedBeforeAnswering: band(research),
    organicChoice: band(organicRuns === 0 ? null : ownChoices / organicRuns),
    headToHeadWinRate: band(matchupsRun === 0 ? null : wins / matchupsRun),
    jobCompletion: band(
      completion === undefined || completion.measure.pooled.runs === 0
        ? null
        : (completion.measure.rate ?? completion.measure.pooled.rate),
    ),
  };
}
