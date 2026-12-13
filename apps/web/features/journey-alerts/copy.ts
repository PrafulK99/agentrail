import type {
  JourneyAlertLineKind,
  JourneyAlertPeriod,
  JourneyAlertReplay,
  SimulationFailureKind,
} from '@agentrail/contracts';

// The API's own words for the same codes (agentrail/apps/api/src/modules/journey-alerts/words.ts),
// which the emails and Slack messages use. Status only, no error name.
const STATUSES: Readonly<Record<string, string>> = {
  '400': 'rejected the request',
  '401': 'waiting on sign-in',
  '403': 'refused access',
  '404': 'not found',
  '409': 'answered with a conflict',
  '422': 'rejected it as invalid',
  '429': 'asked to slow down',
};

const ANSWERS: Readonly<Record<string, string>> = {
  mcp_tool_error: 'the tool returned an error',
  jsonrpc_error: 'the server answered with an error',
  // Production tracking decided: the attempt failed.
  failed: 'production tracking saw it fail',
  // Production tracking decided: the attempt went quiet.
  unknown: 'production tracking saw it go quiet',
};

/**
 * What the product answered, as the status in plain words with its code:
 * `rejected it as invalid (422)`, `not found (404)`.
 */
export function answerWords(answer: string): string {
  const named = ANSWERS[answer];
  if (named !== undefined) return named;
  const words =
    STATUSES[answer] ??
    (Number(answer) >= 500 ? 'failed with a server error' : 'refused it');
  return `${words} (${answer})`;
}

/** The first letter upper-cased, as the API's table words a reason. */
export const sentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * An outside group in the list: `Not found (404)`. No surface word: it was
 * guessed from which recorder saw the request, and the edge records website,
 * API and auth requests alike, so the host says where it went.
 */
export function groupWords(answer: string): string {
  return sentence(answerWords(answer));
}

/** An outside group in full: `Not found (404) on api.mailer.example`. */
export function outsideWords(answer: string, host: string): string {
  return `${groupWords(answer)} on ${host}`;
}

/**
 * Where a job's line stopped: `refused at “Send the email”`, `did not
 * continue after “Add a sending domain”`, `waiting on sign-in at “…”`.
 */
export function lineWords(kind: JourneyAlertLineKind, step: string): string {
  switch (kind) {
    case 'refused':
      return `refused at “${step}”`;
    case 'did_not_continue':
      return `did not continue after “${step}”`;
    case 'waiting_on_sign_in':
      return `waiting on sign-in at “${step}”`;
  }
}

const REASONS: Record<NonNullable<JourneyAlertReplay['reason']>, string> = {
  no_job: 'No job covers this stop, so there is no replay.',
  agent_not_runnable: "Agentrail can't run this agent in its test runs yet.",
  model_not_recorded:
    "Model not recorded: the journey that raised this alert didn't record its model.",
};

const FAILURE_KINDS = {
  product_api_error: 'product API error',
  product_docs_problem: 'product documentation problem',
  package_install_failure: 'package installation failure',
  version_conflict: 'version conflict',
  missing_credentials: 'missing credentials',
  environment: 'environment',
  agent_code: 'agent code',
  existing_code: 'existing code',
  network: 'network',
  not_a_problem: 'not a problem',
} satisfies Record<SimulationFailureKind, string>;

const UTC = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const count = (value: number) => value.toLocaleString('en-US');

const SHORT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

const agents = (value: number) =>
  `${count(value)} ${value === 1 ? 'agent' : 'agents'}`;

export const alertsCopy = {
  title: 'Alerts',
  period: 'Period',
  periodTip:
    'Period narrows the Open tab only. Resolved and Muted list every alert in that state, whatever the period.',
  periodChoices: {
    '24h': '24 h',
    '7d': '7 d',
    '30d': '30 d',
  } satisfies Record<JourneyAlertPeriod, string>,
  category: 'Category',
  kinds: { job: 'Jobs', outside: 'Outside' },
  tabsLabel: 'Alert states',
  tabs: { open: 'Open', resolved: 'Resolved', muted: 'Muted' },
  counting: 'Counting alerts…',
  search: 'Search alerts',
  filter: 'Filter',
  filterTitle: 'Filter alerts',
  reset: 'Reset',
  showResults: 'Show results',
  filterButton: (active: number) =>
    active === 0 ? 'Filter' : `Filter, ${count(active)} active`,
  clearFilters: 'Clear filters',
  noMatches: 'No alerts match these filters',
  emptyTab: { resolved: 'No resolved alerts', muted: 'No muted alerts' },
  number: (value: number) => `ALR-${String(value)}`,
  reasons: {
    refused: 'Request refused',
    did_not_continue: 'Did not continue',
    waiting_on_sign_in: 'Waiting on sign-in (401)',
  } satisfies Record<JourneyAlertLineKind, string>,
  sheet: {
    fallbackTitle: 'Alert',
    subtitle: (category: string, reason: string) => `${category} · ${reason}`,
    previous: 'Previous alert',
    next: 'Next alert',
    close: 'Close',
    stopped: 'Stopped',
    before: 'Before',
    agents: 'Agents',
    none: '—',
    where: 'Where agents stopped',
    request: (request: string, value: number) => `${request} · ${count(value)}`,
    noRequests: 'No failing request recorded.',
    offset: (seconds: number) =>
      `+${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`,
    ok: 'ok',
    failed: 'failed',
    stoppedHere: (how: string) => `Stopped · ${how}`,
    noNextStep: 'no next step',
    evidence: 'Evidence',
    mute: 'Mute',
    unmute: 'Unmute',
    markExpected: 'Mark as expected',
    markOpen: 'Mark as open',
    muted: 'Alert muted',
    unmuted: 'Alert unmuted',
    markedExpected: 'Marked as expected',
    markedOpen: 'Marked as open',
  },
  loading: 'Loading alerts…',
  loadFailed: 'Alerts could not be loaded.',
  refreshFailed: 'Alerts could not be refreshed. Showing what was last loaded.',
  emptyTitle: 'No alerts yet',
  emptyPeriodTitle: (period: JourneyAlertPeriod) =>
    `No alerts in the last ${period === '24h' ? '24 hours' : period === '7d' ? '7 days' : '30 days'}`,
  settlement24hTitle: 'No settled alerts in the last 24 hours',
  settlement24hDescription: (windowMinutes: number) => {
    const hours = Math.round(windowMinutes / 60);
    return `Journeys in this workspace settle ${String(hours)} ${hours === 1 ? 'hour' : 'hours'} after their last step, so settled alerts appear in 7 days or 30 days.`;
  },
  viewSevenDays: 'View 7 days',
  stepLinksTerm: 'proven and inferred steps',
  signInTerm: 'sign-in (401)',
  triage: {
    categories: {
      refused: 'Job stop',
      did_not_continue: 'Did not continue',
      waiting_on_sign_in: 'Sign-in wait',
      outside: 'Outside job',
    },
    moreAgents: (shown: readonly string[], extra: number) =>
      `${shown.join(', ')} +${count(extra)}`,
  },
  agents,
  newBadge: 'New',
  stopCount: (value: number) => (value === 1 ? 'stop' : 'stops'),
  waitingCount: (value: number) =>
    value === 1 ? 'sign-in wait' : 'sign-in waits',
  evidence: (proven: number, inferred: number) =>
    `Proven ${count(proven)} · Inferred ${count(inferred)}`,
  jobMeta: (steps: number, proven: number, inferred: number) =>
    `Workflow · ${count(steps)} ${steps === 1 ? 'step' : 'steps'} · Proven ${count(proven)} · Inferred ${count(inferred)}`,
  noneCounted: 'No agent counted in this job in this period.',
  headline: (stopped: number, counted: number) =>
    `${count(stopped)} of ${count(counted)} stopped`,
  counted: 'counted',
  finished: 'finished',
  signIn: (value: number) => `${count(value)} waiting on sign-in (401)`,
  signInNote:
    'Correct behaviour: a person has to approve the agent. Not in the stopped count, never alerted.',
  perDay: 'Stopped agents per day, by step',
  perDayOutside: 'Stopped agents per day',
  chart: (title: string) => `Stopped agents per day for ${title}`,
  noneStopped: 'No agent stopped in this period.',
  dayLabel: (day: string) => DAY.format(new Date(`${day}T00:00:00Z`)),
  stopped: (value: number) => `${count(value)} stopped`,
  change: {
    up: (previous: number) => `↑ from ${count(previous)}`,
    down: (previous: number) => `↓ from ${count(previous)}`,
    same: 'same',
  },
  line: (kind: JourneyAlertLineKind, step: string) => lineWords(kind, step),
  lineTitle: (kind: JourneyAlertLineKind, step: string, stopped: number) =>
    `${sentence(lineWords(kind, step))} · ${agents(stopped)}`,
  answerCounted: (answer: string, value: number) =>
    `${count(value)} ${answerWords(answer)}`,
  didNotContinue: 'the last step they completed; no failed answer',
  waitingAnswer: answerWords('401'),
  funnel: {
    label: (title: string) => `Funnel for ${title}`,
    index: '#',
    step: 'Step',
    where: 'Where agents stopped',
    counted: 'Counted',
    countedHint: 'a call matched this job',
    finished: 'Finished',
    finishedHint: 'last step accepted',
    formerStep: 'No longer in the job',
    noStop: 'No agent stopped here',
    select: (line: string) => `Show agents that ${line}`,
    none: '—',
  },
  jobAgents: {
    heading: 'Agents',
    label: (title: string) => `Agents counted in ${title}`,
    agent: 'Agent',
    counted: 'Counted',
    finished: 'Finished',
    stopped: 'Stopped',
    waiting: 'Waiting on sign-in',
    none: 'No agent counted in this job in this period.',
  },
  unnamedAgent: 'Agent not named',
  outsideMeta: (firstSeenAt: string) =>
    `Outside known jobs · First seen ${UTC.format(new Date(firstSeenAt))} UTC`,
  inspector: {
    loading: 'Loading the stop…',
    loadFailed: 'This stop could not be loaded.',
    refreshFailed:
      'This stop could not be refreshed. Showing what was last loaded.',
    firstSeen: (at: string) => `First seen ${UTC.format(new Date(at))} UTC`,
    signInNote: (step: string) =>
      `These agents reached “${step}” and were asked to sign in (401). Stopping at sign-in is correct: the agent needs a person to approve it. It is not counted as stopped and never raises an alert.`,
    answers: 'What the product answered',
    beside: (waiting: boolean) =>
      waiting
        ? 'Agents waiting here, beside agents that finished the job'
        : 'Agents that stopped here, beside agents that finished the job',
    stoppedHere: 'Agents that stopped here',
    agent: 'Agent',
    stoppedColumn: (waiting: boolean) =>
      waiting ? 'Waiting here' : 'Stopped here',
    finishedColumn: 'Finished',
    agentsLabel: 'Agents at this stop',
    evidence: 'Proven and inferred',
    mostRecent: 'Most recent journey',
    noRecent: 'No journey stopped here in this period.',
    endedAt: (at: string) => `${UTC.format(new Date(at))} UTC`,
    failed: 'Failed',
    tool: (tool: string) => `Tool ${tool}`,
    // In the alert sheet, whose facts already say how many stopped.
    journeysLatest: 'Journeys that stopped here, latest first',
    journeys: (value: number) =>
      `${count(value)} ${value === 1 ? 'journey' : 'journeys'} stopped here, latest first`,
    requests: 'Last failed request of each journey, latest first',
    outsideWhy: 'Why this happened',
    outsideTopRequests: 'Top failing requests',
    requestAt: (at: string) => `${SHORT.format(new Date(at))} UTC`,
    journeysFailed: 'The journeys could not be loaded.',
    journeysLoading: 'Loading the journeys…',
    noJourneys: 'No journey stopped here in this period.',
    moreJourneys: 'Show more',
  },
  replay: {
    heading: 'Why agents stop here (replay)',
    undecided: 'The replay has not been decided yet.',
    noReplay: 'No replay',
    reason: (reason: NonNullable<JourneyAlertReplay['reason']>) =>
      REASONS[reason],
    running: 'Replay running',
    finished: 'Replay finished',
    notReproduced: 'Did not reproduce',
    notReproducedNote: 'Every replay run finished the job.',
    runsStopped: (stopped: number, runs: number) =>
      `${count(stopped)} of ${count(runs)} ${runs === 1 ? 'run' : 'runs'} stopped`,
    stoppedAt: (step: string | null) =>
      step === null ? 'Stopped at no step of the job' : `Stopped at “${step}”`,
    failureKind: (kind: SimulationFailureKind) =>
      `Failure kind: ${FAILURE_KINDS[kind]}`,
    quote: (text: string) => `“${text}”`,
    openRun: (index: number) => `Open run ${String(index)}`,
  },
} as const;
