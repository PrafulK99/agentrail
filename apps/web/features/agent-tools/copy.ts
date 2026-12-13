import type { AgentToolPeriod, AgentToolSurface } from '@agentrail/contracts';

const n = (value: number) => value.toLocaleString('en-US');
const conjunction = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
});
const list = (names: readonly string[]) => conjunction.format(names);

export const agentToolsCopy = {
  askAnAdmin: 'An Admin sets up journey sources in Settings › Journeys.',
  requestName: 'Tool or protocol method',
  title: 'Real agent traffic',
  loading: 'Loading agent tool analytics',
  invalidFilters: 'Some agent tool filters in the link are invalid',
  resetFilters: 'Clear the filters',

  // The control row
  surface: 'Surface',
  surfaces: {
    mcp: 'MCP',
    webmcp: 'WebMCP',
    cli: 'CLI',
    api: 'API',
  } satisfies Record<AgentToolSurface, string>,
  period: 'Period',
  periods: {
    '24h': 'Last 24 hours',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
    '28d': 'Last 4 weeks',
    '90d': 'Last 3 months',
  } satisfies Record<AgentToolPeriod, string>,
  showScanners: 'Show scanners and internal checks',
  scannersTerm: 'scanners',
  clientFilter: 'Client',
  toolFilter: {
    mcp: 'Tool',
    webmcp: 'Tool',
    cli: 'Command',
    api: 'Route',
  } satisfies Record<AgentToolSurface, string>,

  // The headline row
  vsPrevious: 'vs previous period',
  headlineLabel: 'Real traffic numbers',
  toolErrorsLine: (rate: string) => `${rate} tool errors`,
  tokensLine: (tokens: string) => `${tokens} est. output tokens`,
  noPrevious: 'Nothing in the previous period',
  calls: 'Requests',
  errorRate: 'Request errors',
  toolErrorRate: 'Tool errors',
  p95: 'p95 latency',
  activeClients: 'Active clients',
  tokens: '≈ Output tokens',
  hints: {
    calls:
      'Recorded MCP messages, including protocol notifications, WebMCP tool runs or CLI requests.',
    errorRate:
      'Calls that ended in a protocol error, an HTTP status of 400 or more, or a thrown WebMCP tool.',
    toolErrorRate:
      'Calls the tool answered and said it failed. Counted apart from errors: the call itself worked.',
    p95: '95 of every 100 calls finished within this time.',
    activeClients: 'Distinct clients that made a call in the period.',
    tokens:
      'An estimate: the size of each result divided by four. The model that read it may count differently.',
  },
  unsupportedWords: (unsupported: number) =>
    `${unsupported === 1 ? 'request' : 'requests'} used an unsupported transport`,
  signInWords: (challenged: number) =>
    `${challenged === 1 ? 'was' : 'were'} asked to sign in`,
  quietTipLabel: 'About unsupported transport and sign-in requests',
  quietHint:
    'Neither is an error. Clients probe a server with GET, HEAD or DELETE and get a 405 when it only takes POST, and a request without a credential is asked to sign in first.',

  // Journey stages
  stages: {
    connect: 'Connect',
    connectLine: 'Started a session',
    discover: 'Discover',
    discoverLine: 'Listed your tools',
    call: 'Call',
    callLine: 'Called a tool',
    noData: 'No data',
    hint: 'Distinct journeys with a counted request, then how many of them listed your tools and called one, each as a share of all of them.',
  },
  bands: {
    losing_here: 'Losing here',
    half_drop: 'Half drop',
    steady: 'Steady',
  },
  stagesTitle: 'Journey stages',
  ofJourneys: (share: string) => `${share} of journeys`,
  takeaway: {
    connect: 'Agents connect',
    connectAndList: 'Agents connect and list your tools',
    someList: (listed: number, total: number) =>
      `Agents connect and ${n(listed)} of ${n(total)} ${total === 1 ? 'journey lists' : 'journeys list'} your tools`,
    fewListed: (listed: number, total: number) =>
      `but only ${n(listed)} of ${n(total)} ${total === 1 ? 'journey' : 'journeys'} listed your tools.`,
    fewCalled: (called: number, listed: number) =>
      `but only ${n(called)} of the ${n(listed)} that listed them went on to call one.`,
    seeJourneys: 'See journeys',
  },

  // The failure hero
  bigPicture: 'The big picture',
  failure: {
    afterShare: { percent: 'of ', ratio: '' },
    headline: {
      mcp: 'agent requests to your MCP server failed in this period.',
      webmcp: 'WebMCP tool runs on your pages failed in this period.',
      cli: 'CLI requests to your API failed in this period.',
      api: 'API requests failed in this period.',
    } satisfies Record<AgentToolSurface, string>,
    story: {
      // Names are methods and tools as the server spells them ("initialize",
      // "tools/call"), so no sentence starts with one.
      always: (names: readonly string[]) =>
        `Every request to ${list(names)} fails.`,
      most: (names: readonly string[]) =>
        `Most failures come from ${list(names)}.`,
      often: (names: readonly string[]) =>
        `Failing most often: ${list(names)}.`,
    },
    share: (fromTop: number, calls: number) =>
      `That’s ${n(fromTop)} of ${n(calls)} requests.`,
    afterFix: (count: number, rate: string) =>
      `Fix ${count === 1 ? 'it' : count === 2 ? 'those two' : 'those'} and your error rate drops to about ${rate}.`,
    seeFixes: 'See the fixes',
    numbers: 'Where the failures are',
    requests: 'Requests',
    failed: 'Failed',
    failedLine: (rate: string) => `${rate} of requests`,
    fromTop: (count: number) =>
      `From ${n(count)} ${count === 1 ? 'method' : 'methods'}`,
    methods: (names: readonly string[]) => names.join(' · '),
  },

  // Usage over time
  usage: 'Usage over time',
  usageHint: 'Calls in each period, split by method.',
  usageEmpty: 'No calls in this period',
  otherMethods: 'Other',

  // Tools
  tools: {
    mcp: 'Tools',
    webmcp: 'Tools',
    cli: 'Commands',
    api: 'Routes',
  } satisfies Record<AgentToolSurface, string>,
  toolsHint:
    'Each tool, resource, prompt, command or route. Choose one to filter the page by it.',
  toolOrder: {
    errorRate: 'Sorted by error rate, so what to fix is at the top',
    busiest: 'Busiest first',
  },
  name: {
    mcp: 'Name',
    webmcp: 'Tool',
    cli: 'Command',
    api: 'Route',
  } satisfies Record<AgentToolSurface, string>,
  p95Short: 'p95',
  averageResult: 'Avg size',
  alwaysFails: 'Always fails',
  unnamed: 'No name',
  filterBy: (value: string) => `Filter by ${value}`,
  toolsEmpty: 'No tool was called in this period',

  moreRows: 'Load more',
  loadingMoreTools: 'Loading more tools',

  // Empty states
  noTraffic: 'No real traffic yet',
  addSource: 'Add a source',
  memberLine: 'You can view real traffic. Only admins can add sources.',
  empty: {
    webmcp: {
      title: 'No WebMCP calls yet',
      description:
        'Add the browser script to your pages and the WebMCP tools agents call on them show up here.',
      action: 'Set up the browser script',
    },
    cli: {
      title: 'No CLI calls yet',
      description:
        'Calls to your API from a CLI instrumented with the Agentrail CLI SDK or a CLI Agentrail recognises show up here.',
      action: 'Open journey sources',
    },
    api: {
      title: 'No API calls yet',
      description:
        'HTTP and edge API requests captured by your journey sources show up here.',
      action: 'Open journey sources',
    },
  } satisfies Record<
    Exclude<AgentToolSurface, 'mcp'>,
    { title: string; description: string; action: string }
  >,
};
