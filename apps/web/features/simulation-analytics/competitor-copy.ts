const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
  minimumFractionDigits: 1,
});
const compactPercent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});
const n = (value: number) => value.toLocaleString('en-US');
const times = (count: number) => (count === 1 ? 'once' : `${n(count)} times`);

export const competitorCopy = {
  title: 'Competitors',
  loading: 'Loading competitor comparison',
  unavailable: 'Competitor comparison could not be loaded.',
  empty: 'No competitor data yet',
  showAllActive: (active: number) => `Show all ${n(active)} active competitors`,
  showInactiveOnly: (count: number) => `Show ${n(count)} with no activity`,
  showFewer: 'Show fewer',
  hideInactive: (count: number) => `Hide ${n(count)} with no activity`,

  // The hero funnel
  hero: 'Your products through the funnel',
  heroStages: { found: 'Found', mentioned: 'Mentioned', chosen: 'Chosen' },
  heroLabel: (
    found: number,
    mentioned: number,
    chosen: number,
    firstDelta: string | null,
    secondDelta: string | null,
  ) =>
    [
      `Found ${n(found)}`,
      firstDelta
        ? `Mentioned ${n(mentioned)} (${firstDelta} from Found)`
        : `Mentioned ${n(mentioned)}`,
      secondDelta
        ? `Chosen ${n(chosen)} (${secondDelta} from Mentioned)`
        : `Chosen ${n(chosen)}`,
    ].join(', '),
  stageDelta: (from: number, to: number) => {
    if (from <= 0) return null;
    const pct = Math.round((Math.abs(to - from) / from) * 100);
    if (to < from) return `−${n(pct)}%`;
    if (to > from) return `+${n(pct)}%`;
    return '0%';
  },

  // The big picture
  bigPicture: 'The big picture',
  headline: {
    notFound: 'Agents haven’t found your products yet.',
    found: (found: number) => `Agents found you ${times(found)}`,
    chosenOnly: 'but chose you only',
    chosenCount: (chosen: number) => `and chose you ${times(chosen)}`,
  },
  story: (docs: number, code: number) =>
    code === 0
      ? `Agents opened your docs ${times(docs)} and never wrote code against you.`
      : `Agents opened your docs ${times(docs)} and wrote code against you ${times(code)}.`,
  seeFixes: 'See what to fix',
  seeDrops: 'See where each product drops',
  stripLabel: 'Competitor numbers',
  rivalsChosen: (count: number) => `Rivals were chosen ${times(count)}`,
  foundThenChosen: (found: string, chosen: string) =>
    `${found} found · ${chosen} chosen`,
  rivalLine: (mentioned: number, chosen: number) =>
    `Named in ${n(mentioned)} ${mentioned === 1 ? 'answer' : 'answers'}, chosen ${times(chosen)}`,

  // The takeaway under the stage comparison
  takeaway: {
    moreThanRivals: (ratio: string) =>
      `Agents choose you ${ratio}× more often than competitors`,
    lessThanRivals: (ratio: string) =>
      `Agents choose competitors ${ratio}× more often than you`,
    asOftenAsRivals: 'Agents choose you about as often as competitors',
    dropBut: (from: string, to: string) =>
      `but most drop off between ${from} and ${to}.`,
    dropAlone: (from: string, to: string) =>
      `Most drop off between ${from} and ${to}.`,
    stageWords: {
      discovered: 'being found',
      visitedDocs: 'having their docs read',
      mentioned: 'being mentioned',
      usedInCode: 'being used in code',
      chosen: 'being chosen',
    },
  },
  vsCompetitors: (ratio: string) => `${ratio}× competitors`,
  competitors: 'Competitors',

  // The KPI row
  kpis: {
    chosen: 'Your products chosen',
    foundToChosen: 'Found → chosen',
    vsRivals: (points: string) => `vs ${points} rivals`,
    headToHead: 'Head-to-head win rate',
    record: (won: number, lost: number, neither: number) =>
      `${n(won)} won · ${n(lost)} lost · ${n(neither)} neither`,
    rival: 'Most mentioned rival',
  },

  // You against rivals per stage
  stagesTitle: 'Discovered / Mentioned / Used in code',
  you: 'You',
  them: 'Them',
  neitherLabel: 'Neither',
  gap: (points: number) =>
    `${points > 0 ? '+' : points < 0 ? '−' : ''}${Math.abs(points).toFixed(1)} pts`,

  // Competitor cards
  cards: 'Competitors',
  cardsSubtitle: 'Their funnel shape and how far agents got with each',
  funnelShape: (name: string, stages: readonly string[]) =>
    `${name} across the funnel: ${stages.join(', ')}`,
  stagePart: (stage: string, value: string) => `${stage} ${value}`,
  noShare: 'no runs',
  none: '—',
  dropFootnote: (stage: string, points: number) =>
    `${stage} −${Math.abs(points).toFixed(1)}`,

  // The funnel
  funnel: 'Competitor funnel',
  funnelSubtitle:
    'How often agents found, mentioned and finally chose each product',
  brand: 'Product',
  ownGroup: 'Your products',
  competitorGroup: 'Competitors',
  pickRate: 'Pick rate',
  fewRuns: 'few runs',
  notFound: 'Not found by agents in this period',
  sort: 'Sort by',
  sorts: {
    chosen: 'Chosen',
    pickRate: 'Pick rate',
    found: 'Found',
    mentioned: 'Mentioned',
  },
  own: 'Your product',
  archived: 'Archived',
  stages: {
    discovered: 'Discovered',
    visitedDocs: 'Visited docs',
    mentioned: 'Mentioned',
    usedInCode: 'Used in code',
    chosen: 'Chosen',
  },
  percent: (value: number) => percent.format(value),
  compactPercent: (value: number) => compactPercent.format(value),
  countsOf: (count: number, runs: number) => `${n(count)} of ${n(runs)}`,
  countsLong: (count: number, runs: number) =>
    `${n(count)} of ${n(runs)} ${runs === 1 ? 'run' : 'runs'}`,

  // Head-to-head
  headToHead: 'Head-to-head',
  matchupSubtitle: 'Who the agent picked when the task named both',
  headToHeadLegend: 'Head-to-head legend',
  vsRival: (name: string) => `vs ${name}`,
  winPercent: (share: number) => compactPercent.format(share),
  matchupRecord: (won: number, lost: number, neither: number) =>
    `won · ${n(won)}–${n(lost)}–${n(neither)}`,
  matchupLabel: (
    own: string,
    rival: string,
    won: number,
    neither: number,
    lost: number,
  ) => `${own} won ${n(won)}, neither ${n(neither)}, ${rival} won ${n(lost)}`,
  noMatchups: 'No head-to-head runs in this period.',

  // Chosen share by week
  chart: 'Chosen share by week',
  chartDay: 'Chosen share by day',
  chartSubtitle: (range: string) => `Your products, ${range}`,
  trendCol: 'Over time',
  latestCol: 'Latest share',
  weeklySparklineLabel: (name: string, latest: string) =>
    `${name} chosen share over time, latest ${latest}`,
  noTrend: 'No chosen-share data in this period.',

  // Why agents chose competitors
  reasons: 'Why agents chose competitors',
  reasonsSubtitle: 'Reasons agents gave when they picked a rival over you',
  noReasons: 'No reasons quoted this period',
  noReasonsDetail:
    'No reasons were quoted for rival choices in this period. Reasons show here as soon as an agent explains why it chose a competitor.',
  openStep: (seq: number | null) =>
    seq === null ? 'Open run' : `Open step ${n(seq)}`,

  date: (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
    }),
} as const;
