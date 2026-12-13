import {
  JOURNEY_COUNT_CAP,
  type JourneyActorBasis,
  type JourneyActorKind,
  type JourneyMcpMethod,
  type JourneySourceKind,
  type JourneyStepDriver,
  type JourneyStepDriverRule,
  type JourneyStepEvidence,
  type JourneyStepJoin,
  type JourneySurface,
} from '@agentrail/contracts';
import type { JourneyRange } from './filters';

const ACTOR: Record<JourneyActorKind, string> = {
  agent: 'Agent',
  person: 'Person',
  unknown: 'Unknown',
  crawler: 'Crawler',
};

const BASIS: Record<JourneyActorBasis, string> = {
  verified: 'Verified credential',
  declared: 'Declared',
  observed: 'Observed',
};

const BASIS_HINT: Record<JourneyActorBasis, string> = {
  verified:
    'A check confirmed it: your service checked a signed-in person’s account; an agent’s requests were signed with a key its operator publishes, it connected through that operator’s own OAuth client, or your edge’s platform verified it; or your service checked an agent’s credential and it gave no name.',
  declared:
    'It named itself, in its user agent or its MCP client, and nothing checked it.',
  observed:
    'How its pages were used says so: the pointer path before each click and the typing cadence. Nothing named it or checked a credential.',
};

// How a harness or a model is known, where "observed" alone would not say by what.
const KNOWN_BY: Record<JourneyActorBasis, string> = {
  verified: 'Verified',
  declared: 'Declared',
  observed: 'Observed from behaviour',
};

const DRIVER: Record<JourneyStepDriver, string> = {
  agent: 'Agent',
  person: 'Person',
  unknown: 'Unknown',
};

// Why a page view's driver is what it is, in a reader's words.
const DRIVER_RULE: Record<JourneyStepDriverRule, string> = {
  'no-evidence': 'too little recorded to say',
  modality: 'touch or pen input, which is not judged',
  model: 'the model, fit on sessions whose driver was known',
  'teleport-clicks': 'clicks with no pointer path before them',
  'machine-typing': 'typing faster than a hand can',
  'scripted-input': 'fields filled by a script, with no key or click on them',
  'pointer-path': 'a pointer path before each click',
  'human-typing': 'typing at a human cadence',
  mixed: 'the clicks and the typing disagree',
};

const EVIDENCE: Record<JourneyStepEvidence, string> = {
  anchor: 'Anchor',
  verified: 'Proven',
  inferred: 'Inferred',
  ambiguous: 'Ambiguous',
};

const JOIN: Record<JourneyStepJoin, string> = {
  trace: 'same trace',
  session: 'same session',
  marker: 'tracked link',
  registration: 'same registration',
  inferred: 'timing and fingerprint',
  nested_call: 'a call made inside another request',
};

const SURFACE: Record<JourneySurface, string> = {
  edge: 'Edge',
  firewall: 'Firewall',
  browser: 'Browser',
  http: 'API',
  mcp: 'MCP',
  a2a: 'Agent-to-agent',
  genai: 'AI model',
  auth: 'Sign-in',
  payment: 'Payment',
  custom: 'Custom',
};

const SOURCE_KIND: Record<JourneySourceKind, string> = {
  browser: 'Browser script',
  edge: 'Edge',
  node: 'Server SDK',
  cloudflare_logs: 'Cloudflare logs',
  vercel_logs: 'Vercel logs',
  clickhouse: 'ClickHouse',
  hosted_mcp: 'Agentrail hosting',
};

// What each step was, in a reader's words; any other kind is shown as sent.
const KIND: Readonly<Record<string, string>> = {
  'page.view': 'Page view',
  'http.client': 'Call from the page',
  'agent.tool.executed': 'WebMCP tool call',
  'tool.call': 'MCP tool call',
  'http.discovery': 'Discovery read',
  'agent.registration': 'Agent registration',
  'session.created': 'Sign-in',
};

const ANY_TIME = 'Any time';
const RANGE: Record<JourneyRange, string> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
};

// A UTC day as the date filter shows it: "Nov 3".
const day = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dayLabel = (value: string) => day.format(new Date(`${value}T00:00:00Z`));

// A whole number of seconds as a filter reads it: "45 s", "5 min", "2 h".
function seconds(total: number) {
  if (total < 60 || total % 60 !== 0) return `${total.toLocaleString()} s`;
  if (total % 3600 !== 0) return `${(total / 60).toLocaleString()} min`;
  return `${(total / 3600).toLocaleString()} h`;
}

// The API stops counting past the cap, so such a total is only a floor.
const journeyCount = (total: number) =>
  total > JOURNEY_COUNT_CAP
    ? `${JOURNEY_COUNT_CAP.toLocaleString()}+`
    : total.toLocaleString();

const REQUEST: Partial<Record<JourneySurface, string>> = {
  edge: 'Request',
  http: 'API call',
  mcp: 'MCP call',
};

export const journeysCopy = {
  quickViews: 'Journey views',
  allJourneys: 'All',
  agentJourneys: 'Agents',
  crawlerJourneys: 'Crawlers',
  uncertainLinks: 'Uncertain links',
  pathEvidence: 'How steps are linked',
  observedSpan: 'Observed span',
  diagnostic: 'Refused connection',
  diagnostics: 'Refused connections',
  diagnosticHint:
    'A client tried a connection type your MCP server doesn’t accept, and was refused. It is kept for reference but not counted as a journey.',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  moreEvidence: 'Show more evidence',
  evidenceFilter: 'How steps are linked',
  dateFilter: 'Received',
  anyTime: ANY_TIME,
  rangeLabel: (range: JourneyRange) => RANGE[range],
  customRange: 'Custom range (UTC)',
  fromDay: 'From',
  toDay: 'Through',
  dateRangeError: 'The last day can’t be before the first.',
  // Whole UTC days, both included.
  daysLabel: (from: string | null, to: string | null) => {
    if (from === null)
      return to === null ? ANY_TIME : `Through ${dayLabel(to)}`;
    if (to === null) return `Since ${dayLabel(from)}`;
    return from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;
  },
  apply: 'Apply',
  stepsFilter: 'Steps',
  anySteps: 'Any',
  atLeastSteps: (count: number) => `${count.toLocaleString()}+`,
  fewestSteps: 'At least',
  mostSteps: 'At most',
  stepsRangeError: 'The fewest can’t be more than the most.',
  stepsWholeError: 'Use whole numbers from 1.',
  stepsLabel: (min: number | null, max: number | null) => {
    if (min === null)
      return max === null
        ? 'Any steps'
        : `Up to ${max.toLocaleString()} ${max === 1 ? 'step' : 'steps'}`;
    if (max === null) return `${min.toLocaleString()}+ steps`;
    if (min === max)
      return `${min.toLocaleString()} ${min === 1 ? 'step' : 'steps'}`;
    return `${min.toLocaleString()}–${max.toLocaleString()} steps`;
  },
  durationFilter: 'Duration',
  longerThan: (total: number) => `Over ${seconds(total)}`,
  filterCount: (count: number) => `Filter · ${count.toLocaleString()}`,
  count: journeyCount,
  total: (count: number, activity: 'journeys' | 'diagnostics' = 'journeys') =>
    `${journeyCount(count)} ${activity === 'diagnostics' ? (count === 1 ? 'diagnostic record' : 'diagnostic records') : count === 1 ? 'journey' : 'journeys'}`,
  evidenceFilterLabel: (
    value: 'all_proven' | 'has_inferred' | 'has_ambiguous',
  ) =>
    ({
      all_proven: 'All proven',
      has_inferred: 'Has inferred steps',
      has_ambiguous: 'Has ambiguous steps',
    })[value],
  journeyId: 'Journey ID',
  title: 'Journeys',
  setupAction: 'Set up',
  search: 'Agent name or journey ID…',
  filter: 'Filter',
  shown: (shown: number, total: number) =>
    `${shown.toLocaleString()} of ${total.toLocaleString()} ${
      total === 1 ? 'journey' : 'journeys'
    }`,
  filtersTitle: 'Filters',
  resetFilters: 'Reset',
  showResults: 'Show results',
  showSteps: (name: string) => `Show steps for ${name}`,
  hideSteps: (name: string) => `Hide steps for ${name}`,
  enteredAt: 'Entered at',
  touched: 'Touched',
  location: 'Location',
  locationAbout: 'About location',
  locationHint:
    "The approximate IP location of the journey's first step. It can be a proxy or a hosting provider's network rather than where its user is.",
  locationNotRecorded: 'Not recorded',
  dbIpCredit: 'IP Geolocation by DB-IP',
  lastActive: 'Last received',
  noMatches: 'No journeys match.',
  clearFilters: 'Clear filters',
  // Filters
  whoFilter: 'Who',
  identityFilter: 'Identity',
  touchedFilter: 'Touched',
  agents: 'Agents',
  people: 'People',
  unidentified: 'Unidentified',
  crawlers: 'Crawlers',
  crawlersHint:
    'Programs that read the web for an index or a training set, for nobody’s task. Left out of the other views.',
  notIdentified: 'Not identified',
  clear: 'Clear',
  applyFilters: 'Apply filters',
  verifiedTooltip: (name: string | null) =>
    name === null
      ? 'A check proved an agent made these calls, and it gave no name. This does not prove links between steps.'
      : `A check named it “${name}”: its requests were signed with a key its operator publishes, it connected through that operator’s own OAuth client, or your edge’s platform verified it. This does not prove links between steps.`,
  verifiedPersonTooltip: 'Signed in, and your service checked the account.',
  signedInOn: (site: string) => `Signed in with a ${site} account`,
  signedInShort: 'signed in',
  // A CLI's command, as people type it: `acme deploy create`.
  cliCommand: (name: string, command: string) => `${name} ${command}`,
  // An MCP call, by what it called; a call that failed says so.
  mcpCall: (method: JourneyMcpMethod, name: string, failed: boolean | null) => {
    const action = {
      'tools/call': `Called ${name}`,
      'resources/read': `Read resource ${name}`,
      'prompts/get': `Got prompt ${name}`,
    }[method];
    return failed === true ? `${action} · failed` : action;
  },
  startedOn: (when: string) => `Started ${when}`,
  took: (length: string) => `Took ${length}`,
  inferredCount: (count: number) =>
    count === 1 ? '1 inferred' : `${count.toLocaleString()} inferred`,
  ambiguousCount: (count: number) =>
    count === 1 ? '1 ambiguous' : `${count.toLocaleString()} ambiguous`,
  // First-time setup, on the journeys page
  setupChooserTitle: 'Set up journeys',
  browserOption: 'Browser script',
  startHere: 'Start here',
  browserOptionBody:
    'One line in your pages’ <head>. Records page views, page calls and WebMCP tool calls. Never what people type. On its own it misses agents that never run JavaScript.',
  browserOptionTime: 'About 2 minutes',
  edgeOption: 'Edge',
  edgeOptionBody:
    'A worker in front of your docs and site. Sees every request, including agents that never run JavaScript.',
  edgeOptionTime: 'About 10 minutes · Cloudflare or Vercel',
  serverOption: 'Your servers',
  serverOptionBody:
    'Add your backend’s requests, verified identity, milestones, logs and MCP calls with the Node, Go or Python SDK.',
  serverOptionTime: 'About 10 minutes · Node, Go or Python',
  setupLater: 'Set up later',
  setupElsewhere: 'You can do this any time in',
  setupElsewhereLink: 'Settings · Journeys',
  back: 'Back',
  // The list
  loading: 'Loading journeys…',
  unavailable: 'Journeys could not be loaded.',
  refreshFailed:
    'Journeys could not be refreshed. Showing the last loaded list.',
  empty: 'No journeys yet',
  emptyMember: 'An Admin sets up the sources that send them.',
  emptySetup: 'Set up a source',
  loadingMore: 'Loading…',
  who: 'Who',
  entry: 'Entry',
  surfaces: 'Surfaces',
  steps: 'Steps',
  started: 'Started',
  duration: 'Duration',
  lastActivity: 'Last activity',
  provenOf: (verified: number, steps: number) =>
    `${verified.toLocaleString()} of ${steps.toLocaleString()} proven`,
  // Who
  actor: (kind: JourneyActorKind) => ACTOR[kind],
  basis: (basis: JourneyActorBasis) => BASIS[basis],
  basisHint: (basis: JourneyActorBasis) => BASIS_HINT[basis],
  unnamedAgent: 'An agent',
  unknownClient: 'HTTP client, driver unknown',
  harness: 'Agent',
  model: 'Model',
  knownBy: (basis: JourneyActorBasis) => KNOWN_BY[basis],
  harnessHint:
    'The agent product that made its calls, read from its proven steps: what a check named, else how its calls were made (headers can be copied, so that is evidence, not proof), else what it calls itself. Two agents on one journey show on its page, not here.',
  harnessVersion: (version: string) => `Version ${version}`,
  harnessVersions: (versions: readonly string[]) =>
    `Several versions: ${versions.join(', ')}`,
  harnessMixed: (names: readonly string[]) =>
    `Mixed: ${names.join(' and ')} each made calls`,
  harnessLibrary: (row: string, measuredOn: string) =>
    `Its calls were written the way the HTTP library ${row} uses writes them (measured on ${row} ${measuredOn})`,
  harnessNotRead:
    'None of its calls could be compared with how known agents write theirs, so only its own word names it',
  harnessAlsoDeclared: 'It also names itself so',
  // Why its calls' headers named a harness, or named none.
  wireNotRead:
    'None of its calls could be compared: none recorded both its Accept header and its header names',
  wireNoMatch: (read: number) =>
    `Headers read on ${read === 1 ? '1 call' : `${read.toLocaleString()} calls`}; none matches a known agent`,
  wireMatched: (matched: number, read: number, harness: string) =>
    `${matched.toLocaleString()} of ${read.toLocaleString()} readable calls ${matched === 1 ? 'matches' : 'match'} ${harness}`,
  wireOutnumbered: (matched: number, read: number, harness: string) =>
    `${matched.toLocaleString()} of ${read.toLocaleString()} readable calls ${matched === 1 ? 'matches' : 'match'} ${harness}, too few to name it`,
  operator: 'Operator',
  operatorUnnamed: 'A verified bot',
  operatorVia: (
    via: 'signature' | 'oauth_client' | 'verified_bot',
    category: string | null,
  ) =>
    via === 'signature'
      ? 'Its requests were signed with a key it publishes'
      : via === 'oauth_client'
        ? 'Connected through its own OAuth client'
        : category === null
          ? 'Verified by your edge’s platform'
          : `Verified by your edge’s platform as ${category}`,
  modelPrecision: (p: number) =>
    `Right on ${Math.round(p * 100)}% of test runs it had not seen before.`,
  behaviourNotKnown: 'Not known',
  behaviourNotRead: 'Not read for this journey',
  disagreement: (declared: string, behaved: string) =>
    `Calls itself ${declared}, behaves like ${behaved}`,
  signedIn: 'Signed-in account',
  signedInHint: 'A person’s verified account was used on it.',
  unknownHint: 'Nothing in its steps names an agent or a signed-in person yet.',
  // A journey
  loadingJourney: 'Loading the journey…',
  journeyUnavailable: 'This journey could not be loaded.',
  journeyRefreshFailed:
    'This journey could not be refreshed. Showing what was last loaded.',
  backToList: 'Back to journeys',
  timeline: 'Steps',
  timelineDescription:
    'In order, each with how it joined the anchor: the first step that signed in, or else the first. A verified step is joined by proofs; an inferred one by the model, with how sure it is. A page view also says who drove it, from how the page was used.',
  time: 'Time',
  surface: 'Surface',
  what: 'What',
  evidence: 'How it’s known',
  client: 'Client',
  userAgent: 'User agent',
  step: 'Step',
  none: '—',
  evidenceLabel: (evidence: JourneyStepEvidence) => EVIDENCE[evidence],
  driver: 'Driver',
  driverLabel: (driver: JourneyStepDriver) => DRIVER[driver],
  // Why a step's driver is what it is; with the model's probability where it scored.
  driverHint: (driver: { rule: JourneyStepDriverRule; p: number | null }) =>
    driver.p === null
      ? DRIVER_RULE[driver.rule]
      : `${DRIVER_RULE[driver.rule]}; Agentrail’s model put the chance it was software at ${String(Math.round(driver.p * 100))}%`,
  handoff: (from: JourneyStepDriver, to: JourneyStepDriver) =>
    `Driver changed: ${DRIVER[from].toLowerCase()} to ${DRIVER[to].toLowerCase()}`,
  anchorDetail: 'the other steps join this one',
  joinedBy: (join: JourneyStepJoin) => `by ${JOIN[join]}`,
  confidence: (share: number) =>
    `${Math.round(share * 100).toLocaleString()}% model estimate`,
  surfaceLabel: (surface: JourneySurface) => SURFACE[surface],
  // A step's kind in a reader's words, by its surface where the kind is a
  // bare request.
  kindLabel: (kind: string, surface: JourneySurface) =>
    KIND[kind] ??
    (kind === 'http.request' ? (REQUEST[surface] ?? 'Request') : kind),
  // Setup
  setupTitle: 'Set up journeys',
  setupDescription: 'Connect a source and confirm that events reach Agentrail.',
  backToJourneys: 'Back to journeys',
  sources: 'Sources',
  sourcesLoading: 'Loading sources…',
  sourcesUnavailable: 'Sources could not be loaded.',
  sourcesRefreshFailed:
    'Sources could not be refreshed. Showing the last loaded list.',
  noSources: 'No sources yet',
  noSourcesHint:
    'Add a browser or edge source, install it, then confirm its first event.',
  adminOnly:
    'Only an Admin can set up sources. Ask one to add the browser script or the edge.',
  moreSources: 'Load more sources',
  label: 'Name',
  kind: 'Kind',
  key: 'Key',
  scriptTag: 'script tag',
  state: 'State',
  created: 'Created',
  waiting: 'Waiting for its first event',
  receiving: 'Events received',
  lastSeen: (when: string) => `Last event ${when}`,
  reported: (surfaces: string) => `Reported ${surfaces}`,
  sourceKind: (kind: JourneySourceKind) => SOURCE_KIND[kind],
  addBrowser: 'Add the browser script',
  addEdge: 'Add the edge',
  // Shown while the browser script is the only source that has sent events
  browserOnlyTitle: 'Only the browser script has sent events',
  browserOnlyMisses:
    'An agent that never runs JavaScript leaves no steps, and neither does a visitor whose browser never loads the script, such as one who declines a cookie banner your tag waits for.',
  browserOnlyAdd: 'Add the edge to record every request.',
  browserOnlyFinish:
    'Your other source has not sent an event yet. Finish installing it to record every request.',
  // Creating a source
  createBrowserTitle: 'Add the browser script',
  createBrowserDescription:
    'It records page views, the trace on your pages’ own calls and WebMCP tool calls, and Agentrail keeps a keyed hash of each visitor’s address. How the page is used (timing only, never what is typed) is recorded only when you add data-behaviour="on" to the tag. The key it sends with is public: it can only send this source’s steps.',
  createEdgeTitle: 'Add the edge',
  createEdgeDescription:
    'It records every request to your docs and site, marks the links in what agents read, and sets the session the browser script reads.',
  name: 'Name',
  createServerTitle: 'Create a server source',
  createServerDescription:
    'Your servers send what they handle with the Node, Go or Python SDK: their requests and the calls they make, the identity your application verified, the milestones you name, logs and MCP calls. Bodies, arguments and results are never sent, except an MCP call’s request and result when you turn on the SDK’s payload capture, and those are kept only when an Admin also turns on Capture payloads for this source.',
  browserNamePlaceholder: 'Marketing site',
  edgeNamePlaceholder: 'Docs edge',
  serverNamePlaceholder: 'API servers',
  invalidName: 'Enter a name up to 120 characters.',
  create: 'Create source',
  creating: 'Creating…',
  cancel: 'Cancel',
  createdToast: 'Source created.',
  sourceUnconfirmed:
    'Agentrail may have created the source, but its answer was lost, so its key can’t be shown. Check the list: revoke a new source you can’t use, then create another.',
  sourceNoneListed: 'No new source is listed',
  // The browser snippet
  snippetTitle: 'Paste this into every page',
  snippetBody:
    'Put it in the <head> of your site’s layout, so it loads on every page. Visit a page, then look for Events received and a Last event time in your sources list.',
  snippetLabel: 'Browser script tag',
  firstParty: 'Your API’s addresses (optional)',
  firstPartyHint:
    'Calls from your pages to these origins carry the page’s trace, so the API call is joined to the journey for certain. Your pages’ own origin is included already. Separate them with commas.',
  firstPartyPlaceholder: 'https://api.example.com',
  invalidOrigins: (origins: string) =>
    `Use full origins, with https:// in front: ${origins}`,
  snippetDone: 'Done',
  // The edge secret
  edgeSecretTitle: 'Your edge’s secret and hash key',
  edgeSecretBody:
    'Shown this once. Put them in your edge’s environment; they are not shown again. If one is lost, revoke this source and create another.',
  secretLabel: 'Secret',
  hashKeyLabel: 'Hash key',
  envLabel: 'Environment variables',
  edgePlatformsLabel: 'Where your site runs',
  edgePlatforms: { cloudflare: 'Cloudflare Workers', vercel: 'Vercel' },
  edgeExampleLabel: 'Cloudflare Worker',
  edgeMiddlewareLabel: 'Vercel middleware',
  edgeMiddlewareHint: (placeholder: string) =>
    `Middleware cannot change an answer it passes on, so origin fetches your site itself. Replace ${placeholder} with an address of your site that this middleware does not run on, or every request fails.`,
  edgeInstallLabel: 'Install command',
  edgeDone: 'I have saved them',
  // The server secret
  serverSecretTitle: 'Your servers’ secret and hash key',
  serverSecretBody:
    'Shown this once. Put them in your servers’ environment, with the collector endpoint below; they are not shown again. If one is lost, revoke this source and create another.',
  serverEndpointLabel: 'Collector endpoint',
  serverSdksLabel: 'SDK',
  serverSdks: { node: 'Node', go: 'Go', python: 'Python' },
  serverInstallLabel: (sdk: string) => `Install the ${sdk} SDK`,
  serverGuide: (sdk: string) => `Set up the ${sdk} SDK`,
  serverDone: 'I have saved them',
  copyLabels: (what: string) => ({
    idle: `Copy the ${what}`,
    copied: `${what} copied`,
    failed: `Could not copy the ${what}`,
  }),
  // Revoking
  revoke: 'Revoke',
  revokeLabel: (label: string) => `Revoke ${label}`,
  revokeTitle: 'Revoke this source?',
  revokeDescription:
    'Its key stops working at once: whatever it sends is refused, and its pages or edge stop adding steps. The steps it already sent stay in their journeys.',
  confirmRevoke: 'Revoke source',
  revoking: 'Revoking…',
  revokedToast: 'Source revoked.',
  // The hash key
  hashKeyTitle: 'Hash key',
  hashKeyDescription:
    'Edges hash visitor addresses and user ids with it before anything leaves your site, and Agentrail hashes each browser visitor’s address with it on arrival. Replace it if it leaks.',
  replaceHashKey: 'Replace hash key',
  replaceHashKeyTitle: 'Replace the hash key?',
  replaceHashKeyDescription:
    'Agentrail makes a new key and forgets this one. Give the new key to every edge and server component: what they hashed with the old key is never compared with what they hash with the new one, so a step on either side joins a journey only by its session, trace or marker. Edge sources you create from now on show the new key.',
  confirmReplaceHashKey: 'Replace key',
  replacingHashKey: 'Replacing…',
  replacedHashKeyTitle: 'Your new hash key',
  replacedHashKeyBody:
    'Put it in the environment of every edge and server component, in place of the old key. Edge sources you create from now on show it too.',
  hashKeyDone: 'I have saved it',
} as const;
