export const executionCopy = {
  title: 'Executions',
  loading: 'Loading executions…',
  loadingRuns: 'Loading runs…',
  unavailable: 'Executions could not be loaded.',
  unavailableTitle: 'Couldn’t load runs',
  // A refresh failed: the rows read at `time` stay, with what failed.
  staleRuns: (time: string, reason: string) =>
    `Showing runs from ${time}. Live updates stopped: ${reason}`,
  refresh: 'Refresh',
  empty: 'No runs yet',
  runAWorkflow: 'Run a workflow',
  noMatches: 'No runs match these filters',
  clearFilters: 'Clear filters',
  filterTitle: 'Filters',
  resetFilters: 'Reset',
  showResults: 'Show results',
  filterAgent: 'Agent',
  filterStatusLabel: 'Status',
  filterRepositoryLabel: 'Repository',
  countingRuns: 'Counting runs…',
  more: 'Load more executions',
  loadingMore: 'Loading…',
  prompt: 'Scenario',
  source: 'Source',
  model: 'Model',
  duration: 'Duration',
  allProducts: 'All products',
  mentionedAny: 'Mentioned or not',
  usedInCodeAny: 'Used in code or not',
  emptyProject: 'Empty project',
  kindFilter: 'Kind',
  allKinds: 'All',
  agentModelsUnavailable:
    'The agents and models to filter by could not be loaded.',
  filterRepository: 'Filter by repository',
  allRepositories: 'All repositories',
  repositoriesUnavailable: 'The repositories to filter by could not be loaded.',
  // A run's status, in the words the API filters by.
  statuses: {
    waiting: 'Waiting',
    running: 'Running',
    finished: 'Finished',
    failed: 'Failed',
    timed_out: 'Timed out',
    couldnt_start: "Couldn't start",
    interrupted: 'Interrupted',
    cancelled: 'Cancelled',
  },
  filterStatus: 'Filter by status',
  allStatuses: 'All statuses',
  searchPrompts: 'Search scenarios',
  range: 'When',
  ranges: {
    all: 'All runs',
    today: 'Today',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
  },
  filter: 'Filter',
  filterCount: (count: number) =>
    count === 1 ? '1 filter' : `${String(count)} filters`,
  result: 'Result',
  spend: 'Spend',
  runCount: (runs: number) => `${String(runs)} ${runs === 1 ? 'run' : 'runs'}`,
  agent: 'Agent',
  ran: 'Ran',
  today: 'Today',
  yesterday: 'Yesterday',
  expandRun: 'Show run details',
  collapseRun: 'Hide run details',
  openRun: 'Open run',
  runFailed: 'Run failed',
  rowsPerPage: 'Rows per page',
} as const;

const LOG_KIND_WORDS: Readonly<Record<string, { one: string; many: string }>> =
  {
    msg: { one: 'message', many: 'messages' },
    user: { one: 'prompt', many: 'prompts' },
    think: { one: 'thought', many: 'thoughts' },
    tools: { one: 'tool', many: 'tools' },
    web: { one: 'web', many: 'web' },
    browser: { one: 'browser', many: 'browser' },
    mcp: { one: 'MCP', many: 'MCP' },
    cli: { one: 'CLI', many: 'CLI' },
    usage: { one: 'usage', many: 'usage' },
    meta: { one: 'note', many: 'notes' },
  };

export const executionDetailCopy = {
  runDetails: 'Run details',
  started: 'Started',
  journeyMetrics: [
    'Duration',
    'Cost',
    'Tokens',
    'LLM calls',
    'Tool calls',
    'Errors',
  ],
  loading: 'Loading the execution…',
  unavailable: 'This execution could not be loaded.',
  refreshFailed:
    'This execution could not be refreshed. Showing what was last loaded.',
  allExecutions: 'All executions',
  session: (agent: string) => `${agent} run`,
  cancel: 'Cancel',
  copyPrompt: {
    idle: 'Copy scenario',
    copied: 'Scenario copied',
    failed: 'The scenario could not be copied',
    action: 'Copy',
  },
  preferencePrompt: 'Standalone scenario',
  prompt: 'Scenario',
  repository: 'Repository',
  duration: 'Duration',
  attempt: 'Attempt',
  tokens: 'Tokens',
  cost: 'Cost',
  notCounted: 'Not counted',
  tokensSpent: (input: string, output: string) => `${input} in / ${output} out`,
  tokensCached: (read: string, written: string) =>
    `${read} cache read / ${written} cache write`,
  modelCalls: (calls: number) =>
    calls === 1 ? '1 model call' : `${String(calls)} model calls`,
  attemptOption: (attempt: number, count: number) =>
    `${String(attempt)} of ${String(count)}`,
  loadingAttempts: 'Loading the attempts…',
  attemptsUnavailable: 'The attempts could not be loaded.',
  recordIncomplete: 'The record is incomplete.',
  steps: {
    queued: 'Queued',
    preparing: 'Preparing the session',
    running: 'Starting the agent',
  },
  stepStates: {
    done: 'Done',
    current: 'Under way',
    failed: 'Stopped here',
    pending: 'Not reached',
  },
  // Where a run that has not ended is, stage by stage.
  progress: 'Progress',
  progressSteps: {
    queued: 'Queued',
    preparing: 'Preparing the session',
    running: 'Running the agent',
    finishing: 'Storing the record',
  },
  loadingLive: 'Loading the log so far…',
  liveUnavailable: 'The log so far could not be loaded.',
  liveRefreshFailed:
    'The log could not be refreshed. Showing what was last loaded.',
  waitingForRunner: 'Waiting for a machine to start it.',
  liveNote: 'Live: the log is read again every 10 seconds.',
  download: 'Download code',
  downloading: 'Downloading…',
  downloadFailed: 'The code could not be downloaded.',
  tabs: {
    result: 'Result',
    journey: 'Journey',
    logs: 'Log',
    files: 'Files changed',
    network: 'Network',
    count: (label: string, count: number) => `${label} ${String(count)}`,
  },
  entries: (count: number) =>
    count === 1 ? '1 entry' : `${String(count)} entries`,
  kindBreakdown: (kinds: readonly string[]) => kinds.join(', '),
  logKind: (kind: string, count: number) => {
    const word = LOG_KIND_WORDS[kind] ?? { one: kind, many: kind };
    return `${String(count)} ${count === 1 ? word.one : word.many}`;
  },
  viewJourney: 'View journey',
  viewLog: 'View log',
  viewFiles: 'View files',
  viewNetwork: 'View network',
  filesNone: 'None',
  filesUntouched: 'The agent didn’t edit the repository',
  preferenceUntouched:
    'Standalone scenarios only ask a question, so the agent read and answered without touching the repository.',
  sites: (count: number) => (count === 1 ? '1 site' : `${String(count)} sites`),
  hostsContacted: 'Sites contacted',
  connections: 'Connections',
  received: 'Received',
  sent: 'Sent',
  acrossHosts: 'Across all hosts',
  requestsAndUploads: 'Requests and uploads',
  siteRequests: (requests: number) =>
    requests === 1 ? '1 request' : `${String(requests)} requests`,
  tcpConnections: (count: number) =>
    count === 1 ? '1 connection' : `${String(count)} connections`,
  sitesContacted: 'Sites contacted',
  sitesOrder: 'Sorted by data received',
  trafficShare: (share: number) => `${String(share)}% of traffic`,
  modelCallsAside: (count: number) =>
    count === 1
      ? '1 model call is counted in token usage, not in this traffic.'
      : `${String(count)} model calls are counted in token usage, not in this traffic.`,
  rawEvents: 'All network events',
  rawEventsHint: (count: number) =>
    count === 1
      ? '1 lookup and connection'
      : `${String(count)} lookups and connections`,
  showAll: 'Show all',
  hideRaw: 'Hide',
  filter: 'Filter',
  loadingNetwork: 'Loading the network record…',
  networkUnavailable: 'The network record could not be loaded.',
  noNetwork: 'The record holds no request or connection.',
  moreNetwork: 'Load more',
  networkColumns: {
    at: 'Time',
    phase: 'Phase',
    kind: 'Kind',
    name: 'Name',
    what: 'What happened',
  },
  networkKinds: {
    exchange: 'Request',
    tcp: 'Connection',
    passthrough: 'Passed through',
    tls_refused: 'Certificate refused',
    tls_abandoned: 'Handshake abandoned',
  },
  networkPhases: { setup: 'Setup', agent: 'Agent', after: 'After' },
  networkChip: 'net',
  networkChipHint:
    'Each request and connection, at the time it began among the agent’s steps.',
  networkBytes: (sent: string, received: string) =>
    `${sent} sent / ${received} received`,
  networkMs: (ms: number) => `${String(ms)} ms`,
  notDecrypted: 'not decrypted',
  keyPlaced: 'test key placed',
  noServerName: 'no server name',
  port: (port: number) => `port ${String(port)}`,
  networkTitle: 'Network activity during the run',
  networkAbout: 'About network activity',
  logView: 'Rows shown',
  logViewAbout: 'About the rows shown',
  focus: 'focus',
  focusHint: 'Messages, reasoning, and tool use from the agent',
  all: 'all',
  allHint: 'Every event, including usage and bookkeeping',
  showKinds: 'Kinds shown',
  loadingLogs: 'Loading the log…',
  logsUnavailable: 'The log could not be loaded.',
  noRows: 'Nothing of these kinds was recorded.',
  // The terminal window's title, and the name of its scrollback.
  terminalTitle: (agent: string, project: string) => `${agent} — ${project}`,
  scrollback: 'Session log',
  moreLogs: 'Load more',
  loadingMoreLogs: 'Loading…',
  damaged: (count: number) =>
    count === 1
      ? '1 stored line could not be read and is not shown.'
      : `${String(count)} stored lines could not be read and are not shown.`,
  // A call's whole input, and a call's whole output, open the same way.
  openHints: {
    expand: '(click to expand)',
    collapse: '(click to collapse)',
    moreLines: (count: number) =>
      `… +${String(count)} ${count === 1 ? 'line' : 'lines'}`,
  },
  failed: 'Failed',
  // What a call's dot shows by colour, for a screen reader.
  callState: {
    pending: 'No output yet',
    succeeded: 'Succeeded',
    failed: 'Failed',
  },
  // The run's persona at one of the agent's questions.
  personaTerm: 'persona',
  persona: {
    answered: (reply: string) => `Persona answered: ${reply}`,
    noReply: 'Persona: no reply needed',
    failed: (why: string) => `Persona could not answer: ${why}`,
  },
  loadingFullOutput: 'Loading the full output…',
  fullOutputUnavailable: 'The full output could not be loaded.',
  filesChanged: (count: number) =>
    count === 1 ? '1 file changed' : `${String(count)} files changed`,
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
  loadingFiles: 'Loading the changes…',
  filesUnavailable: 'The changes could not be loaded.',
  filesRefreshFailed:
    'The changes could not be refreshed. Showing what was last loaded.',
  noChanges: 'The agent changed no files.',
  loadingFilePatch: 'Loading the change…',
  filePatchUnavailable: 'This change could not be loaded.',
  fileStatus: {
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
  },
  renamedFrom: (path: string) => `from ${path}`,
  binary: 'Binary file',
  webActivity: 'Web activity',
  web: 'Web',
  browser: 'Browser',
  mcp: 'MCP',
  cli: 'CLI',
  pagesReached: 'Pages reached',
  toolCalls: 'Tool calls',
  commands: 'Commands',
  // Count each item by type; while more remain to load,
  // the counts say they are partial.
  webCounts: (searches: number, pages: number, complete: boolean) =>
    [
      searches === 0
        ? undefined
        : searches === 1
          ? '1 search'
          : `${String(searches)} searches`,
      pages === 0
        ? undefined
        : pages === 1
          ? '1 page'
          : `${String(pages)} pages`,
    ]
      .filter((part) => part !== undefined)
      .join(' · ') + (complete ? '' : ' so far'),
  searches: 'Searches',
  pages: 'Pages',
  pagesOpened: 'Pages opened',
  countsSoFar: 'so far',
  receivedAmount: (amount: string) => `${amount} received`,
  receivedMost: (amount: string, host: string) =>
    `${amount} received, most from ${host}`,
  viewAllActivity: 'View all activity',
  loadingWebActivity: 'Loading the activity…',
  // Says only what this panel knows: it reads the agent's log, where local
  // commands (a build, a lint) are not listed, and the Network tab reads the
  // proxy, which can hold a request an SDK made.
  noWebActivity: 'No web activity to show.',
  webActivityUnavailable: 'The web activity could not be loaded.',
  moreWebActivity: 'Load more',
} as const;

// Run again from a run's page: one new run of the scenario as it is now.
export const runAgainCopy = {
  open: 'Run again',
  title: 'Run this scenario again',
  counts: 'Counts against your monthly runs.',
  agentModel: 'Agent and model',
  noModels: 'This scenario runs on no agent and model now.',
  loading: 'Loading the scenario…',
  unavailable: 'The scenario could not be loaded.',
  run: 'Run',
  starting: 'Starting…',
  cancel: 'Cancel',
  close: 'Close',
  openRun: 'Open run',
  started: (agentModel: string) => `Run started on ${agentModel}.`,
  // The answer was lost: a run may have started (the route takes no
  // idempotency key), so the person checks Executions before another.
  unconfirmed:
    'The run may have started without the answer arriving. Check Executions before starting another.',
} as const;

export const settingsCopy = {
  open: 'Run settings',
  title: 'Run settings',
  samplesPerAgent: 'Runs per agent and model',
  aboutSamples: 'About runs per agent and model',
  samplesDialogHint:
    'How many times each scenario runs on each agent and model per period. More runs smooth out one-off answers. Runs started by hand count too.',
  decreaseSamples: 'Fewer runs',
  increaseSamples: 'More runs',
  loading: 'Loading the run settings…',
  unavailable: 'The run settings could not be loaded.',
  readOnly: 'Only an Admin can change these.',
  invalidSamples: 'Enter a whole number, 1 or more.',
  cadence: 'How often',
  aboutCadence: 'About how often',
  cadenceDialogHints: {
    daily: 'Runs once a day, starting at midnight UTC.',
    weekly: 'Runs once a week, starting Monday at midnight UTC.',
  },
  cadences: { daily: 'Daily', weekly: 'Weekly' },
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Run settings saved.',
  appliesFromNextRun: 'Applies from the next scheduled run.',
} as const;

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : `${String(count)} ${many}`;

/** scenarios × agents × samples, in the run-settings dialog's words. */
export function settingsRunCount(
  scenarios: number,
  agents: number,
  samples: number,
  cadence: 'daily' | 'weekly',
) {
  const runs = scenarios * agents * samples;
  const period = cadence === 'daily' ? 'day' : 'week';
  return `${plural(scenarios, '1 scenario', 'scenarios')}, ${plural(agents, '1 agent', 'agents')}, ${plural(samples, '1 run', 'runs')} = ${plural(runs, '1 run', 'runs')} a ${period}`;
}

// A run's journey: its steps, grouped into stages, on the run's page.
export const journeyCopy = {
  loading: 'Loading the journey…',
  unavailable: 'The journey could not be loaded.',
  stages: {
    understand: 'Understand the project',
    research: 'Research',
    compare: 'Compare',
    decide: 'Decide',
    install: 'Install',
    build: 'Build',
    verify: 'Verify',
    finish: 'Finish',
  },
  // Where a stage's name has little room: the path's rows, the went-back line.
  shortStages: {
    understand: 'Understand',
    research: 'Research',
    compare: 'Compare',
    decide: 'Decide',
    install: 'Install',
    build: 'Build',
    verify: 'Verify',
    finish: 'Finish',
  },
  notReached: 'Not reached',
  // A step's label on its chip, in plain words from what it did and what it
  // was about; never the command it ran.
  labels: {
    readFile: (file: string) => `Read ${file}`,
    readProject: 'Read the project',
    readDocs: (subject: string) => `Read ${subject} docs`,
    readPackageDocs: 'Read package docs',
    installed: (subject: string) => `Installed ${subject}`,
    installedPackages: 'Installed packages',
    edited: (file: string, more: number) =>
      more === 0 ? `Edited ${file}` : `Edited ${file} and ${String(more)} more`,
    editedFiles: 'Edited files',
    checks: {
      tests: 'Ran tests',
      build: 'Ran a build',
      lint: 'Ran lint',
      typecheck: 'Ran type check',
      start_app: 'Started the app',
      call_app: 'Called the app',
      run_app_code: "Ran the app's code",
    },
    check: 'Ran a check',
    searched: (query: string) => `Searched “${query}”`,
    command: 'Ran a command',
    opened: (page: string) => `Opened ${page}`,
    browsed: 'Used the browser',
    pageDidNotLoad: 'The page did not load',
    browserActions: {
      listedTabs: 'Listed the browser’s tabs',
      openedTab: 'Opened a new tab',
      switchedTab: 'Switched tabs',
      closedTab: 'Closed a tab',
      closedBrowser: 'Closed the browser',
      installedBrowser: 'Installed the browser',
      resized: 'Resized the browser window',
    },
    readPage: 'Read the page',
    called: (subject: string) => `Called ${subject}`,
    calledMcp: 'Called an MCP server',
    compared: (subject: string) => `Compared ${subject}`,
    comparedProducts: 'Compared products',
    chose: (subject: string) => `Chose ${subject}`,
    choseProduct: 'Chose a product',
    message: 'Wrote a message',
    finalAnswer: 'Final answer',
    // A chip that stands for consecutive steps of one action.
    times: (label: string, count: number) => `${label} ×${String(count)}`,
  },
  yourSite: 'Your site',
  found: {
    task: 'From the task',
    search_result: 'From a search result',
    command_output: "From the project or a command's output",
    page_link: 'From a link on a page',
    typed: 'Typed from memory',
  },
  foundOn: (found: string, site: string) => `${found} · ${site}`,
  networkHost: (host: string, connections: number, bytes: string) =>
    `${host} · ${plural(connections, '1 request or connection', 'requests or connections')} · ${bytes}`,
  failed: 'Failed',
  // Read after a step's label, for a screen reader.
  stepFailed: ', failed',
  stepAt: (at: string) => `, at ${at}`,
  stepPlace: (at: string, first: number, last: number) =>
    first === last
      ? `at ${at} · step ${String(first)}`
      : `at ${at} · steps ${String(first)}–${String(last)}`,
  foundColumn: 'Found',
  network: 'Network',
  noNetworkRecord: 'No network record for this attempt',
  noConnections: 'No connections while this step ran',
  openInLog: (step: number) => `Open in log at step ${String(step)}`,
  replay: 'Replay',
  pause: 'Pause',
  stepsIn: (steps: number, duration: string) =>
    `${String(steps)} ${steps === 1 ? 'step' : 'steps'} in ${duration}`,
  legend: {
    thinking: 'Thinking',
    tool: 'Tool call',
    expected: 'Expected error',
    failed: 'Failed',
  },
  detail: {
    done: 'Done',
    started: 'Started',
    took: 'Took',
    share: 'Share',
    shareOf: (percent: number) => `${String(percent)}% of the run`,
    url: 'URL',
    pageAt: (page: string) => `The page at this step: ${page}`,
    stepOf: (place: number, total: number) =>
      `Step ${String(place)}/${String(total)}`,
    keys: 'J / K',
    previous: 'Previous step',
    next: 'Next step',
    openLog: 'Open in log',
    copyUrl: {
      idle: 'Copy URL',
      copied: 'URL copied',
      failed: 'The URL could not be copied',
    },
  },
  scrubber: 'Where the replay is',
  // The Report's three shares; none is coloured good or bad.
  percentages: {
    checksPassed: 'Checks the agent ran that passed',
    checksDetail: (passed: number, checks: number) =>
      `${String(passed)} of ${plural(checks, '1 check', 'checks')} · not the same as doing the job`,
    noChecks: 'No check ran',
    beforeFirstEdit: 'Time before first edit',
    firstEditAt: (at: string) => `First edit at ${at}`,
    noEdit: 'No file was edited',
    afterGoingBack: 'Time after going back',
    returnsDetail: (returns: number, time: string) =>
      `${plural(returns, '1 return', 'returns')} · ${time}`,
  },
  signals: {
    failedChecks: 'Failed checks',
    passedAt: (seq: number) => `passed at #${String(seq)}`,
    notRerun: 'not rerun',
    noFailedChecks: 'No check failed',
    failedFoot: 'Click one to move the replay to it',
    slowest: 'Slowest steps',
    noSteps: 'No steps',
    slowestFoot: 'Time until the next step started',
    wentBack: 'Went back',
    wentBackFoot: 'Stage over time; each dot is a return',
    wentBackLabel: (returns: number) =>
      `The stage over time, with ${plural(returns, '1 return', 'returns')}`,
    /** A return's dot, which moves the replay to it. */
    returnDot: (stage: string, at: string) => `Back to ${stage} at ${at}`,
    network: 'Network',
    networkFoot: 'Hosts by bytes received',
    noHosts: 'No connections',
  },
  replayBar: {
    previous: 'Previous step',
    next: 'Next step',
    speed: 'Replay speed',
    speedOf: (speed: number) => `${String(speed)}×`,
    position: (step: number, steps: number, at: string, end: string) =>
      `Step ${String(step)}/${String(steps)} · ${at} / ${end}`,
  },
  views: {
    label: 'View',
    path: 'Path',
    map: 'Map',
    pathTitle: 'The path',
    mapTitle: 'What the run touched',
  },
  path: {
    rowPlace: (at: string, time: string) => `${at} · ${time}`,
    returned: 'Came back',
    slowest: 'Slowest step',
  },
  map: {
    label: 'What the run touched, up to the selected step',
    agent: 'agent',
    branches: {
      files: 'files',
      docs: 'docs',
      web: 'web',
      packages: 'packages',
      checks: 'checks',
      network: 'network',
      commands: 'commands',
      answer: 'answer',
    },
    branchCount: (branch: string, seen: number, all: number) =>
      `${branch} ${String(seen)}/${String(all)}`,
    docs: (name: string) => `${name} docs`,
    search: (query: string) => `“${query}”`,
    command: (seq: number) => `Command #${String(seq)}`,
    kinds: {
      read: 'Read',
      edited: 'Edited',
      ran: 'Ran or installed',
      connected: 'Connected',
      failed: 'Failed',
      not_yet: 'Not yet',
    },
    thisStep: 'This step',
    dot: (label: string, kind: string) => `${label}, ${kind}`,
  },
  inspector: {
    untilNext: (time: string) => `${time} until next step`,
    backAfter: (stage: string) => `Back after ${stage}`,
    soFar: 'So far',
    counts: {
      filesRead: 'Files read',
      filesEdited: 'Files edited',
      checks: 'Checks',
      failed: 'Failed',
      packages: 'Packages',
      hosts: 'Hosts',
    },
    networkDuring: 'Network during this step',
  },
  lanes: {
    label: 'The run over time; click a lane to move the replay there',
    stages: 'Stages',
    steps: 'Steps',
    wentBack: 'Went back',
    networkIn: 'Network in',
    failed: 'Failed',
  },
  breakdowns: {
    time: 'Where the time went',
    found: 'How it found pages',
    sites: 'Whose pages',
    noPages: 'No web pages in this run',
    siteKinds: {
      workspace_product: 'your site',
      competitor: 'competitors',
      other: 'other sites',
    },
  },
  // A damaged line's position is its step number: the runner numbers every
  // line it writes.
  damaged: (steps: readonly number[]) =>
    steps.length === 1
      ? `Step ${String(steps[0])} could not be read`
      : `Steps ${steps.slice(0, -1).join(', ')} and ${String(steps.at(-1))} could not be read`,
} as const;

export const executionResultsCopy = {
  finalAnswer: 'Agent’s final answer',
  openRunLog: 'Open in run log',
  evaluationFailure: 'Some results could not be checked',
  evaluationFailureHint:
    'When a check fails to run, that result is unknown. It doesn’t mean the task failed.',
  loading: 'Loading results…',
  verdictLabel: 'About this result',
  stepsReached: (reached: number, total: number) =>
    `Workflow steps reached: ${String(reached)} of ${String(total)}`,
  stepsReachedLabel: 'About steps reached',
  deciding: (signal: string) => `Deciding check: ${signal}`,
  decidingLabel: 'About the deciding check',
  // The words the API writes for a reached step and the deciding signal.
  yes: 'Yes',
  decidingMark: ' · deciding signal',
  refresh: 'Refresh results',
  unavailable: 'Results could not be loaded.',
  title: 'Result',
  answer: (agent: string) => `${agent}’s answer`,
  chose: (agent: string, choice: string) => `${agent} chose ${choice}.`,
  picked: (choice: string) => `Picked ${choice}`,
  mentioned: 'Mentioned',
  notMentioned: 'Not mentioned',
  neverCameUp: 'Never came up in the answer',
  namedNotChosen: 'Named, but not recommended',
  sourcesRead: 'Sources read',
  searchesBefore: (count: number) =>
    count === 1
      ? '1 search before answering'
      : `${String(count)} searches before answering`,
  wentBack: 'Went back',
  wentStraight: 'Went straight through',
  returnedEarlier: 'Returned to an earlier phase',
  runFailed: 'Run failed',
  attemptTitle: (attempt: number) => `Results · Attempt ${String(attempt)}`,
  description:
    'What the record of this attempt shows. Whether the job was done comes from the record, not from what the agent says.',
  notStarted: 'This run has no attempt yet.',
  incomplete: 'The record checked for this result is incomplete.',
  unknownRecord: 'It is not known yet whether the record is complete.',
  passStates: {
    not_judged: 'No result yet',
    judging: 'Checking',
    judged: 'Checked',
    failed: 'Check failed',
    no_record: 'Nothing to check',
  },
  details: 'What the check found',
  empty: 'Checked; nothing found.',
  earlier: 'Checked with an older question',
  states: {
    judged: 'Checked',
    failed: 'Check failed',
    earlier_version: 'Earlier version',
    not_judged: 'No result yet',
  },
  openEvidence: (seq: number) => `Open log step ${String(seq)}`,
} as const;

// The journey's Browser card: the run's browser watched back, and where the
// agent went on one map.
export const browserCopy = {
  watchAgent: (agent: string) => `Watch ${agent} do this run`,
  replaySummary: (duration: string | null, pages: number) =>
    [
      'Session replay',
      duration,
      pages === 0 ? null : plural(pages, '1 page', 'pages'),
    ]
      .filter((part) => part !== null)
      .join(' · '),
  title: 'Browser',
  views: { replay: 'Replay', flight: 'Flight path' },
  loading: 'Loading the browser recording…',
  videoUnavailable: 'The browser recording could not be loaded.',
  frameUnavailable: 'This screenshot could not be loaded.',
  // A video stored without its start time cannot be lined up with the steps.
  notSynced: 'Video not synced',
  noFrame: 'The browser showed no page yet.',
  noScreenshot: 'No screenshot of this page.',
  idle: (page: string) => `Browser idle · ${page}`,
  typed: (characters: number) =>
    `Typed ${plural(characters, '1 character', 'characters')}`,
  click: 'Click',
  surfaces: {
    computer: 'Agent’s computer',
    website: 'Website',
    signup: 'Sign-up',
    docs: 'Docs',
    api: 'API',
    mcp: 'MCP server',
    other: 'Other sites',
  },
  surfaceNotes: {
    computer: 'shell, files',
    website: 'pages',
    signup: 'account',
    docs: 'guides',
    api: 'requests',
    mcp: 'tool calls',
    other: 'search, competitors',
  },
  cards: {
    shell: 'Shell',
    fetch: 'Web fetch',
    search: 'Web search',
    markdown: 'Markdown page',
    api: 'API request',
    mcp: 'MCP call',
    file: 'File',
    question: 'Question to you',
    answer: 'Final answer',
    step: 'Step',
  },
  failed: 'failed',
  ok: 'ok',
  running: 'running',
  strip: 'The run, by surface',
  stepAt: (label: string, surface: string, at: string) =>
    `${at} · ${surface} · ${label}`,
  split: {
    title: 'Time on your product vs elsewhere',
    on: 'on your product',
    yours: (time: string) => `Yours ${time}`,
    competitor: (time: string) => `Competitor ${time}`,
    other: (time: string) => `Other ${time}`,
  },
  surfacesUsed: 'Your surfaces used',
  switched: 'Surface switches',
  wentBack: 'Went back',
  wentBackNote: (backs: number) =>
    backs === 0
      ? 'never revisited a place'
      : 'to a page or request it had already used',
  times: (count: number) => `×${String(count)}`,
  steps: (count: number) => plural(count, '1 step', 'steps'),
  mapLabel: 'Where the agent went, one lane per surface',
  boxLabel: (label: string, surface: string, times: number) =>
    times > 1
      ? `${label}, ${surface}, ${String(times)} times`
      : `${label}, ${surface}`,
  note: 'One lane per surface. A page or request used more than once is one box with ×N. Red dashed arrows go back to something already used. Choose a page to see it, or any other box to move the replay to it.',
  // A page's box, opened.
  noShot: 'No screenshot',
  visited: (count: number) =>
    count === 1 ? 'Visited once' : `Visited ${String(count)} times`,
  playFrom: 'Play from here',
  pageShot: (page: string) => `Screenshot of ${page}`,
  wentBackTo: (place: string, steps: number, at: string) =>
    `Went back to ${place} after ${plural(steps, '1 step', 'steps')} · ${at}`,
} as const;

// The Journey tab's player: the recording on its stage, the scrubber, its
// controls, the steps as moments, and the requests behind Developer details.
export const playerCopy = {
  idle: (left: string) => `Agent is idle ${left}`,
  scrubber: 'Recording position',
  failedStep: (label: string, at: string) => `Failed step at ${at}: ${label}`,
  failedRequest: (method: string, url: string, at: string) =>
    `Failed request at ${at}: ${method} ${url}`,
  play: 'Play',
  pause: 'Pause',
  previous: 'Previous step',
  next: 'Next step',
  speed: 'Playback speed',
  speedOf: (speed: number) => `${String(speed)}×`,
  skipIdle: 'Skip idle',
  scene: 'Scene',
  fullscreen: 'Fullscreen',
  fullscreenUnavailable: 'Fullscreen could not be opened.',
  skipped: (seconds: string) => `Skipped ${seconds} idle`,
  moments: 'Moments',
  playing: 'Playing',
  momentAt: (label: string, at: string) => `${at} · ${label}`,
  details: 'Developer details',
  requests: (count: number) => plural(count, '1 request', 'requests'),
  errors: 'errors',
  method: 'Method',
  request: 'Request',
  status: 'Status',
  time: 'Time',
  // A request that got no response, in place of its status.
  noResponse: 'Failed',
  took: (ms: number) => `${ms.toLocaleString()} ms`,
  noRequests: 'No requests',
  loadingRequests: 'Loading the requests…',
  requestsUnavailable: 'The requests could not be loaded.',
} as const;
