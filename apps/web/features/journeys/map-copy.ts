const ordinals = new Intl.PluralRules('en', { type: 'ordinal' });
const SUFFIX: Partial<Record<Intl.LDMLPluralRule, string>> = {
  one: 'st',
  two: 'nd',
  few: 'rd',
};
// "2nd", "3rd", "11th".
const ordinal = (value: number) =>
  `${value.toLocaleString()}${SUFFIX[ordinals.select(value)] ?? 'th'}`;
const count = (value: number, one: string, many: string) =>
  `${value.toLocaleString()} ${value === 1 ? one : many}`;

// The journey page's Map tab: where the agent went, visit by visit.
export const mapCopy = {
  views: 'Journey views',
  trace: 'Trace',
  map: 'Map',
  title: 'Journey map',
  cli: 'CLI',
  summary: (actor: string, host: string) =>
    host === '' ? actor : `${actor} on ${host}`,
  places: 'Places',
  visits: 'Visits',
  returns: 'Returns',
  errors: 'Errors',
  noErrors: 'No step failed among the steps read.',
  noReturns: 'The agent went back to no place among the steps read.',
  chart:
    'Each place the agent touched, on its own lane against time. Visits that would overlap are one run',
  legend: {
    segment: 'Time at a place',
    flag: 'Failed step',
    badge: 'Visit, in order',
    returning: 'Back to a place',
    burst: 'A run of hops',
  },
  hops: (value: number) => count(value, 'hop', 'hops'),
  burstTitle: (from: number, to: number) =>
    `Visits ${from.toLocaleString()}\u2013${to.toLocaleString()}`,
  burstName: (range: string, hops: number) =>
    `Visits ${range}, ${count(hops, 'hop', 'hops')}`,
  burstHint:
    'Select a visit to see its steps. Select this run again to spread it out.',
  wholeJourney: 'Whole journey',
  path: 'Path',
  pathSummary: (visits: number, places: number, duration: string) =>
    `${count(visits, 'visit', 'visits')} to ${count(places, 'place', 'places')} · ${duration}`,
  nthVisit: (nth: number) => `${ordinal(nth)} visit`,
  visitCount: (value: number) => count(value, 'visit', 'visits'),
  stepCount: (value: number) => count(value, 'step', 'steps'),
  failedCount: (value: number) => count(value, 'failed step', 'failed steps'),
  // A lane's name for a screen reader: the badge beside it is a number only.
  laneName: (place: string, visits: number, failed: number) =>
    [
      place,
      count(visits, 'visit', 'visits'),
      ...(failed > 0 ? [count(failed, 'failed step', 'failed steps')] : []),
    ].join(', '),
  visitName: (
    number: number,
    place: string,
    nth: number,
    steps: number,
    failed: number,
  ) =>
    [
      `Visit ${number.toLocaleString()}: ${place}`,
      count(steps, 'step', 'steps'),
      ...(nth > 1 ? [`${ordinal(nth)} visit`] : []),
      ...(failed > 0 ? [count(failed, 'failed step', 'failed steps')] : []),
    ].join(', '),
  visitTitle: (number: number, nth: number) =>
    nth > 1
      ? `Visit ${number.toLocaleString()} · ${ordinal(nth)} time here`
      : `Visit ${number.toLocaleString()}`,
  offset: (clock: string) => `+${clock}`,
  between: (from: string, to: string) => `+${from} → +${to}`,
  cameFrom: (place: string) => `From ${place}`,
  began: 'Where the journey began',
  wentTo: (place: string) => `then ${place}`,
  ended: 'where it ended',
  timeThere: 'Time there',
  steps: 'Steps',
  failedSteps: 'Failed steps',
  failed: 'Failed',
  showInTrace: 'Show in trace',
  close: 'Show the whole path',
  pickStep: (label: string) => `Choose ${label} to show in the trace`,
} as const;
