const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;
const n = (value: number) => value.toLocaleString('en-US');
const runWord = (runs: number) => (runs === 1 ? 'run' : 'runs');
const plural = (count: number, one: string, many: string) =>
  `${n(count)} ${count === 1 ? one : many}`;

export const analyticsScreenCopy = {
  title: 'Analytics',
  invalidFilters: 'Some analytics filters are invalid',
  correctFilters:
    'Correct these filters in the link, or clear them to open Analytics.',
  clearInvalidFilter: (label: string) => `Clear ${label} filter`,
  loading: 'Loading Analytics',
  loadingTopics: 'Loading filters',

  // The tabs
  views: {
    label: 'Analytics view',
    simulations: 'Simulations',
    effort: 'Agent effort',
    competitors: 'Competitors',
    agentTools: 'Real traffic',
    new: 'New',
  },

  // The filter sheet
  filters: {
    title: 'Filters',
    open: (range: string, active: number) =>
      active === 0
        ? `Filters, ${range}`
        : `Filters, ${range}, ${n(active)} more ${active === 1 ? 'filter' : 'filters'} on`,
    range: 'Range',
    ranges: { '7d': '7 days', '28d': '4 weeks', '90d': '3 months' },
    agents: 'Agents',
    allAgents: 'All agents and models',
    topic: 'Topic',
    allTopics: 'All topics',
    tag: 'Tag',
    allTags: 'All tags',
    mcp: 'MCP setting',
    mcpSettings: { found: 'Found by the agent', preinstalled: 'Preinstalled' },
    interrupted: 'Include interrupted runs',
    cohort: 'Scenario kind',
    cohorts: {
      all: 'All scenarios',
      not_named: 'Organic',
      head_to_head: 'Head-to-head',
      named: 'Branded',
    },
    product: 'Product',
    loading: 'Loading filters',
    reset: 'Reset',
    show: 'Show results',
  },

  // Link filters and their alert
  period: 'Period',
  periodRange: (from: string, to: string) => `${from} – ${to}`,
  pair: 'Agent and model',
  topic: 'Topic',
  tag: 'Tag',
  mcp: 'MCP setting',
  mcpSettings: { found: 'Found by the agent', preinstalled: 'Preinstalled' },
  workflowFilter: 'Workflow',
  scenarioFilter: 'Scenario',
  productFilter: 'Product',
  allProducts: (count: number) => `All products (${n(count)})`,

  // Shared value shapes
  countsOf: (showed: number, runs: number) => `${n(showed)} of ${n(runs)}`,
  runsOf: (showed: number, runs: number) =>
    `${n(showed)} of ${n(runs)} ${runWord(runs)}`,
  lowSample: 'Low sample',
  none: '—',

  // KPI cards
  bands: {
    losing: 'Losing',
    light: 'Light',
    winning: 'Winning',
    strong: 'Strong',
  },
  kpisLabel: 'Headline numbers',
  takeaway: {
    finishesEvery: 'finish every job',
    finishesMost: 'finish most jobs',
    winsEvery: 'win every head-to-head',
    winsMost: 'win most head-to-heads',
    agents: (parts: readonly string[]) => `Agents ${parts.join(' and ')}`,
    weak: {
      organicNone: {
        but: 'but none pick you unless you’re named.',
        alone: 'No agent picks you unless you’re named.',
      },
      organicFew: {
        but: 'but few pick you unless you’re named.',
        alone: 'Few agents pick you unless you’re named.',
      },
      completion: {
        but: 'but many jobs go unfinished.',
        alone: 'Many jobs go unfinished.',
      },
      headToHead: {
        but: 'but rivals win most head-to-heads.',
        alone: 'Rivals win most head-to-heads.',
      },
      headToHeadNeither: {
        but: 'but most head-to-heads end with neither product picked.',
        alone: 'Most head-to-heads end with neither product picked.',
      },
    },
    seeChoices: 'See who they pick instead',
  },
  kpis: {
    organic: 'Organic choice',
    organicHint:
      'Of the requests that didn’t name your product, how many ended with the agent choosing it.',
    organicLine: (showed: number, runs: number) =>
      `${n(showed)} of ${n(runs)} unprompted ${runWord(runs)}`,
    organicNone: 'No unprompted run judged yet',
    headToHead: 'Head-to-head win rate',
    headToHeadHint:
      'Of the requests that compared your product with one competitor, how many the agent settled on yours.',
    headToHeadLine: (won: number, lost: number, neither: number) =>
      `${n(won)} won · ${n(lost)} lost · ${n(neither)} neither`,
    headToHeadNone: 'No head-to-head run judged yet',
    completion: 'Job completion',
    completionHint:
      'Of the runs that reached the job, how many got it done. Needed a person then got it done counts as done.',
    noWorkflows: 'No workflows yet',
    noneReached: 'No run reached the job yet',
    research: 'Researched before answering',
    researchHint:
      'Runs where the agent searched the web or read pages before it gave its answer.',
    researchLine: (searches: number | null, pages: number | null) =>
      [
        searches === null ? null : `${searches.toFixed(1)} searches`,
        pages === null ? null : `${pages.toFixed(1)} pages`,
      ]
        .filter((part) => part !== null)
        .join(' · '),
    researchCounts: (researched: number, runs: number) =>
      `${n(researched)} of ${n(runs)} ${runWord(runs)}`,
    researchNone: 'No run recorded its research yet',
  },

  // The trend chart
  trend: {
    title: 'Over time',
    label: 'Trend',
    flat: {
      organic: {
        title: 'No unprompted picks yet',
        line: (runs: number) =>
          `0 of ${n(runs)} ${runWord(runs)} chose your products without being named.`,
      },
      headToHead: {
        title: 'No head-to-head wins yet',
        line: (runs: number) =>
          `0 of ${n(runs)} head-to-head ${runWord(runs)} settled on your product.`,
      },
      completion: {
        title: 'No finished jobs yet',
        line: (runs: number) =>
          `0 of ${n(runs)} ${runWord(runs)} that reached the job got it done.`,
      },
    },
    hint: 'One line per agent and model. Dashed parts are periods with too few runs for a steady percentage; hover a point for its counts.',
    modes: {
      organic: 'Organic choice',
      headToHead: 'Head-to-head',
      completion: 'Job completion',
    },
    titles: {
      organic: 'Organic choice over time',
      headToHead: 'Head-to-head win rate over time',
      completion: 'Job completion over time',
    },
    empty: {
      organic: 'No unprompted run judged in this period',
      headToHead: 'No head-to-head run judged in this period',
      completion: 'No run reached the job in this period',
    },
    lowSampleSeries: (pair: string) => `${pair} · low sample`,
    pointNote: (showed: number, runs: number) =>
      `${n(showed)} of ${n(runs)} ${runWord(runs)}`,
  },

  // One card per agent and model
  agents: {
    title: 'Agents',
    hint: 'Each agent and model on its own. Agents are never added together: their steps and costs are not comparable totals.',
    picksYou: 'Picks you',
    headToHead: 'Head-to-head',
    finishes: 'Finishes job',
    runs: 'Runs',
    steps: 'Steps',
    cost: 'Cost per run',
    unpriced: 'Not fully priced',
    unpricedHint:
      'Some model calls have no list price, so this cost is lower than the real one.',
  },

  // The big picture, shared by Agent effort and Competitors
  bigPicture: 'The big picture',

  // Agent effort's hero
  effortHero: {
    headline: {
      research: 'of an agent’s time goes to research.',
      verify: 'of an agent’s time goes to checking its work.',
      understand: 'of an agent’s time goes to understanding the task.',
    },
    stepsByOutcome: 'Typical steps by outcome',
    succeededRuns: 'Successful runs',
    failedRuns: 'Failed runs',
    noSteps: 'Stopped before step 1',
    blockedHeadline: (count: number) =>
      count === 1
        ? '1 workflow went unfinished.'
        : `${n(count)} workflows went unfinished.`,
    costHeadline: (cost: string) => `A run costs ${cost} on average.`,
    runHeadline: (count: number) =>
      `${n(count)} ${runWord(count)} measured in this period.`,
    story: {
      goodFinish: (steps: number) =>
        `Good runs finish in about ${n(steps)} ${steps === 1 ? 'step' : 'steps'}.`,
      failedTake: (steps: number) =>
        steps === 0
          ? 'failed runs stopped before taking a step'
          : `failed runs take ${n(steps)}`,
      blocked: (count: number) =>
        count === 1
          ? 'one workflow never gets done'
          : `${n(count)} workflows never get done`,
      sentence: (parts: readonly string[]) => {
        const text = parts.join(', and ');
        return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
      },
    },
    seeFixes: 'See what to fix',
    openLatest: 'Open the latest run',
    phasesTitle: (runs: number) => `${n(runs)} ${runWord(runs)}, by phase`,
    phases: {
      research: 'Research',
      verify: 'Verify',
      understand: 'Understand',
    },
    phaseBar: (parts: readonly string[]) => parts.join(', '),
    phasePart: (phase: string, share: string) => `${phase} ${share}`,
    sharePct: (share: number) => `${Math.round(share * 100)}%`,
    stripLabel: 'Effort in numbers',
    typical: 'Typical job',
    typicalLine: 'When the run succeeds',
    failed: 'Failed run',
    failedLine: (percent: number | null) =>
      percent === null
        ? 'When the run fails'
        : `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${Math.abs(Math.round(percent))}% vs a good run`,
    blocked: 'Can’t finish',
    blockedUnit: (count: number) => (count === 1 ? 'workflow' : 'workflows'),
    blockedLine: (steps: number | null) =>
      steps === null
        ? 'No run got the job done'
        : steps === 0
          ? 'Stopped before step 1'
          : `The last run stopped after ${n(steps)} ${steps === 1 ? 'step' : 'steps'}`,
    blockedNone: 'Every workflow got done',
    cost: 'Cost per run',
    costLine: (tokens: string | null, runs: number) =>
      [
        tokens === null ? null : `about ${tokens} tokens`,
        `${n(runs)} ${runWord(runs)}`,
      ]
        .filter((part) => part !== null)
        .join(' · '),
    stepsUnitLabel: (steps: number) =>
      `${n(steps)} ${steps === 1 ? 'step' : 'steps'}`,
    stepsUnit: (steps: number) => (steps === 1 ? 'step' : 'steps'),
  },

  // Agent effort
  effort: {
    matrix: 'Effort by job and agent',
    matrixSubtitle: 'Lower is better. Red cells are where agents struggle most',
    job: 'Job',
    ratio: (ratio: number) => `${ratio.toFixed(1)}×`,
    steps: (steps: number) => `${n(steps)} ${steps === 1 ? 'step' : 'steps'}`,
    earlierVersion: 'Earlier version',
    failedCell: 'Didn’t finish',
    bands: {
      up_to_1_5x: 'Up to 1.5×',
      '1_5_to_2x': '1.5–2×',
      over_2x: 'Over 2×',
    },
    legend: 'Effort bands',
    ratioKey: '× = steps taken ÷ ideal steps',
    ideal: (steps: number) =>
      `Ideal ${n(steps)} ${steps === 1 ? 'step' : 'steps'}`,
    noJobs: 'No job was run in this period',
    byWorkflow: 'Effort by workflow',
    byWorkflowSubtitle: 'Which jobs take agents the most work',
    workflowCol: 'Workflow',
    outcomeCol: 'Outcome',
    costCol: 'Cost',
    stepSpread: (low: number, high: number) =>
      Math.round(low) === Math.round(high)
        ? n(Math.round(high))
        : `${n(Math.round(low))}–${n(Math.round(high))}`,
    workflowOutcome: {
      done: 'Did the job',
      partial: (showed: number, runs: number) =>
        `${n(showed)} of ${n(runs)} did the job`,
      ofRuns: (showed: number, runs: number) =>
        `${n(showed)} of ${n(runs)} ${runWord(runs)}`,
      failedCount: (failed: number) =>
        `${n(failed)} ${runWord(failed)} didn’t finish`,
      didntFinish: 'Didn’t finish',
    },
    table: 'Effort by agent and model',
    tableSubtitle: 'Who works hardest for the same jobs',
    pair: 'Agent and model',
    runs: 'Runs',
    stepsPerRun: 'Steps per run',
    tokensPerRun: 'Tokens per run',
    costPerRun: 'Cost per run',
    tokensHint:
      'Uncached input, cache reads and writes, and output, per finished job.',
    noFinishedJob: 'No finished job',
    notAvailable: 'Not reported',
  },

  // Workflows
  workflows: {
    title: 'Workflows',
    hint: 'Each workflow’s job completion and median steps in the period.',
    workflow: 'Workflow',
    completion: 'Job completion',
    steps: 'Median steps',
    stepsHint:
      'Median steps of a finished job, per agent. With several agents, the lowest and highest of their medians.',
    stepsRange: (low: number, high: number) =>
      low === high ? n(low) : `${n(low)}–${n(high)}`,
    agents: (count: number) => plural(count, 'agent', 'agents'),
    surface: 'Surface',
    organic: 'Organic choice',
    paused: 'Paused',
    archived: 'Archived',
    showUnmeasured: (count: number) => `Show ${n(count)} with no runs`,
    hideUnmeasured: (count: number) => `Hide ${n(count)} with no runs`,
  },

  // By topic
  topics: {
    title: 'By topic',
    hint: 'Runs per topic in the period, and how often the agent mentioned and chose your product.',
    topic: 'Topic',
    runs: 'Runs',
    mentioned: 'Mentioned',
    chosen: 'Chosen',
    rate: 'Choice rate',
    empty: 'No topic has a judged run in this period',
  },

  // Who wins
  whoWins: 'Who wins',
  whoWinsCohort: 'Scenario kind',
  judgedRuns: (runs: number) => `${n(runs)} judged ${runWord(runs)}`,
  whoWinsHint:
    'What agents chose in the end. Switch between requests that didn’t name your product, did name it, or compared it with a competitor.',
  choiceCohorts: {
    not_named: 'Organic',
    named: 'Branded',
    head_to_head: 'Head-to-head',
  },
  unlisted: 'Unlisted',
  archived: 'Archived',
  other: (products: number) => `Other (${n(products)})`,
  diy: 'Built own (DIY)',
  noChoiceRow: 'No choice',
  yourProducts: 'Your products',
  yourProduct: 'Your product',
  shareOf: (showed: number) => `(${n(showed)})`,
  whoWinsNone: (cohort: string) => `No ${cohort.toLowerCase()} choices yet`,

  // Empty views
  emptyTitle: 'No simulation runs in this period',
  runWorkflow: 'Run a workflow',

  // Rate values
  runs: (showed: number, runs: number) =>
    `${n(showed)} of ${n(runs)} ${runWord(runs)}`,
  doneOfReached: (done: number, reached: number) =>
    `${n(done)} of ${n(reached)} reached ${runWord(reached)}`,
  notEnough: 'Not enough runs yet',
  pct,
} as const;
