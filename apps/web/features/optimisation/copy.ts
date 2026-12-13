const n = (value: number) => value.toLocaleString('en-US');
const round = (value: number) => n(Math.round(value * 10) / 10);
const runs = (count: number) => `${n(count)} ${count === 1 ? 'run' : 'runs'}`;
/** A median of steps: one step only when it is exactly 1. */
const steps = (value: number) =>
  `${round(value)} ${value === 1 ? 'step' : 'steps'}`;
const changes = (value: number) =>
  `${round(value)} repeated ${value === 1 ? 'change' : 'changes'}`;

/** Bytes as a person reads them: 412 KB, 1.2 MB. */
function bytes(value: number): string {
  if (value < 1_000) return `${n(Math.round(value))} B`;
  if (value < 1_000_000) return `${n(Math.round(value / 1_000))} KB`;
  return `${round(value / 1_000_000)} MB`;
}

/** The steps heat map and its panel. */
export const optimisationCopy = {
  title: 'Product steps per scenario',
  description:
    'Each cell shows the typical number of product steps in runs that succeeded, and how many runs. Darker means heavier for that agent, so compare down a column, not across. Pick a cell for details.',
  hiddenUnrun: (count: number) =>
    `${n(count)} unrun ${count === 1 ? 'scenario' : 'scenarios'} hidden`,
  showUnrun: (count: number) => `Show ${n(count)} unrun`,
  hideUnrun: 'Hide unrun',
  mapLabel: 'Median product steps per done run, per scenario and agent',
  askHeading: 'Scenario',
  workflowGroup: 'Scenarios with a workflow: done means the job got done',
  choiceGroup:
    'Scenarios with no workflow: done means the agent chose your product',
  scale: [
    'Fewest steps for that agent',
    '',
    '',
    '',
    'Most steps for that agent',
  ] as const,
  cellValue: (value: number) => steps(value),
  cellDetail: (count: number) => runs(count),
  cellLabel: (ask: string, pair: string, steps: number, count: number) =>
    `${ask}, ${pair}: median ${round(steps)} product steps over ${runs(count)}`,
  loading: 'Loading product steps',
  emptyTitle: 'No runs that did the job yet',
  emptyDescription:
    'Steps appear here once scheduled runs get the job done, or choose your product on a scenario with no workflow.',
  // The panel
  doneRuns: (count: number, workflowAsk: boolean) =>
    `${runs(count)} ${workflowAsk ? 'got the job done' : 'chose your product'}`,
  afterDeadEnd: (value: number | null) =>
    value === null ? null : `Median ${steps(value)} after a dead end`,
  repeated: (value: number | null) =>
    value === null ? null : `median ${changes(value)}`,
  placesTitle: 'Where the steps went',
  placesDescription:
    'In the order runs first reached each place. IDs in addresses are replaced with <id>, so two runs reading the same endpoint count as one place.',
  placeHeading: 'Place',
  runsHeading: 'Runs',
  stepsHeading: 'Median steps',
  bytesHeading: 'Median bytes received',
  placeRuns: (count: number, of: number) => `${n(count)} of ${n(of)}`,
  bytes,
  noBytes: 'None recorded',
  noBytesHint:
    'Nothing went over the network: a command, an MCP call, a click, or a page the agent’s provider read for it.',
  noPlaces: 'No product steps in these runs.',
  docsTitle: 'Read the docs or not',
  docsNote:
    'A comparison, not proof: runs that read the docs may differ in other ways. Only a tested change shows that a docs edit helps.',
  readDocs: 'Read your docs',
  didNotRead: 'Didn’t read them',
  docsGroup: (
    done: number,
    total: number,
    workflowAsk: boolean,
    median: number | null,
    tokens: number | null,
  ) =>
    [
      `${workflowAsk ? 'job done in' : 'chose your product in'} ${n(done)} of ${n(total)}`,
      median === null ? null : `median ${steps(median)}`,
      tokens === null ? null : `median ${n(Math.round(tokens))} tokens`,
    ]
      .filter((part) => part !== null)
      .join(' · '),
  noDocsRuns: 'No runs',
  overTime: 'Over time',
  measure: 'Measure',
  steps: 'Product steps',
  tokens: 'Total tokens',
  medianSteps: 'Median product steps',
  medianTokens: 'Median total tokens',
  noTokens: 'This agent reports no token usage, so there is nothing to chart.',
  harnessFrom: (version: string) => `Agent version ${version} from here`,
  fixedHere: (headline: string | undefined) =>
    headline === undefined
      ? 'A recommendation became Fixed here'
      : `Fixed here: ${headline}`,
  recommendationsTitle: 'Recommendations at these places',
  openRecommendation: 'Open the recommendation',
  recommendationStatus: { open: 'Open', fixed: 'Fixed' } as const,
  newSeries: (model: string) =>
    `Counted separately from here: a new scenario version, workflow version or model (${model})`,
  seriesLabel: (measure: string, index: number, model: string) =>
    index === 0
      ? `${measure} · ${model}`
      : `${measure} · part ${String(index + 1)} · ${model}`,
  fixedIn: (period: string, headline: string | undefined) =>
    `${period}: ${headline === undefined ? 'a recommendation' : headline} became Fixed`,
  pageReadsWithoutBytes:
    'Some reads have no bytes: the agent read the page on its provider’s side, or the request got no response. They still count as steps.',
  chartLabel: (ask: string, pair: string) =>
    `${ask}, ${pair}: median per done run, by period`,
  formatSteps: (value: number) => round(value),
  formatTokens: (value: number) =>
    value >= 1000 ? `${n(Math.round(value / 1000))}k` : n(Math.round(value)),
};
