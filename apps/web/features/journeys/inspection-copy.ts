import type {
  InspectedJourneyStep,
  JourneyMcpMethod,
  JourneySurface,
  JourneyVisualLink,
  JourneyStepContext,
} from '@agentrail/contracts';

import { journeysCopy } from './copy';

const PLACEMENT = {
  diagnostic: journeysCopy.diagnostic,
  proven: 'Proven',
  inferred: 'Inferred',
  ambiguous: 'Ambiguous',
} as const;
const PHASE = {
  created: 'Agent registered',
  claim_completed: 'Claim completed',
  expired: 'Registration expired',
  revoked: 'Registration revoked',
} as const;
const RULE = {
  trace: 'Shared trace',
  trace_link: 'Trace parent',
  session: 'Shared session',
  marker: 'Link marker',
  registration: 'Registration',
  inferred: 'Model inference',
  nested_call: 'Untraced call inside a request',
} as const;
const CHECK = {
  trusted_context: 'Trusted capture context',
  trace_steps_within_bound: 'Trace size within bound',
  trace_duration_within_bound: 'Trace duration within bound',
  single_principal: 'Single principal',
  same_egress: 'Same network',
  single_identity: 'Single identity',
  within_journey_span: 'Within journey span',
  other_condition: 'Additional proof condition',
} as const;
const CLOCK = {
  reference: 'Reference clock',
  consistent: 'Consistent correction',
  containment: 'Request containment',
  conflicting: 'Conflicting clock evidence',
  underdetermined: 'Not enough clock evidence',
  unavailable: 'No clock correction recorded',
} as const;
const SIGNATURE = {
  verified: 'Signature verified',
  invalid: 'Invalid signature',
  directory_unreachable: 'Signature directory unreachable',
  unsupported: 'Signature unsupported',
  unchecked: 'Signature not checked',
} as const;

const list = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

// What a journey did on each surface, as its summary sentence says it.
const NARRATIVE: Record<JourneySurface, (count: number) => string> = {
  edge: (count) => `requested ${counted(count, 'page', 'pages')}`,
  firewall: (count) =>
    `was screened by the firewall ${counted(count, 'time', 'times')}`,
  browser: (count) => `took ${counted(count, 'step', 'steps')} in a browser`,
  http: (count) => `made ${counted(count, 'API call', 'API calls')}`,
  mcp: (count) => `made ${counted(count, 'MCP call', 'MCP calls')}`,
  a2a: (count) =>
    `sent ${counted(count, 'agent-to-agent message', 'agent-to-agent messages')}`,
  genai: (count) => `made ${counted(count, 'AI model call', 'AI model calls')}`,
  auth: () => 'signed in',
  payment: (count) => `took ${counted(count, 'payment step', 'payment steps')}`,
  custom: (count) => `sent ${counted(count, 'custom event', 'custom events')}`,
};

export const inspectionCopy = {
  title: 'Journey tracker',
  summary: 'Summary',
  narrative: (name: string, parts: readonly string[]) =>
    `${name} ${list.format(parts)}.`,
  narrativePart: (surface: JourneySurface, count: number) =>
    NARRATIVE[surface](count),
  replayJourney: 'Replay journey',
  seeAllEvents: 'See all events',
  facts: 'Journey facts',
  journeyDuration: 'Duration',
  proven: 'Proven',
  share: (part: number, whole: number) =>
    `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`,
  milestones: 'Milestones',
  eventsTab: 'Events',
  number: '#',
  searchTitle: 'Search',
  errorsTitle: 'Status',
  traceTitle: 'Journey trace',
  sourcesOpen: (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? 'source' : 'sources'}`,
  laneFailed: 'Failed',
  observed: 'Recorded steps',
  inspector: 'Event details',
  selectEvent: 'Select a step to see what was recorded and how it is linked.',
  graphHint:
    'Source types are recorded by your integrations. Nearby events are grouped. Connections show stored evidence; only arrows indicate causal order. Exact times are in event details.',
  errorsOnly: 'HTTP errors',
  gapBefore: 'Gap before event',
  gapMarks: (shown: number, total: number) =>
    `Showing ${shown.toLocaleString()} of ${total.toLocaleString()} long gaps. Exact gaps remain in event details.`,
  durationMarks:
    'A block spans the recorded time of its events. A short block is a point event. Select a group to see its events.',
  observation: (action: string, duration: string) =>
    `${action} · recorded duration ${duration}`,
  nodeEvidence: (counts: {
    diagnostic: number;
    proven: number;
    inferred: number;
    ambiguous: number;
  }) =>
    `${counts.proven} proven, ${counts.inferred} inferred, ${counts.ambiguous} ambiguous, ${counts.diagnostic} diagnostic`,
  graphLabel:
    'Observed journey across recorded source types. Select an event or a group, or use the event list below.',
  identity: 'Who it was',
  received: 'Last received',
  identityHint:
    'Verified means a check confirmed the caller. Otherwise the name is what the caller calls itself. Neither proves two steps belong to the same journey.',
  signatureCount: (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? 'step has a verified signature' : 'steps have verified signatures'}`,
  milestone: 'Recorded milestone',
  claimTime: (value: string) => `${value} from registration to claim`,
  anchor: 'Anchor',
  anchorHint: 'The reference event for membership; it may still be ambiguous.',
  placement: (value: JourneyStepContext['placement'] | 'diagnostic') =>
    PLACEMENT[value],
  phase: (value: NonNullable<JourneyStepContext['registration']>['phase']) =>
    PHASE[value],
  rule: (value: JourneyVisualLink['rule']) => RULE[value],
  check: (value: JourneyVisualLink['checks'][number]['name']) => CHECK[value],
  clockBasis: (value: JourneyStepContext['clock']['basis']) => CLOCK[value],
  signature: (value: NonNullable<JourneyStepContext['signature']>['outcome']) =>
    SIGNATURE[value],
  placementHint: (value: JourneyStepContext['placement']) =>
    ({
      proven: 'A chain of hard links joins this step to the anchor.',
      inferred: 'At least one estimated link joins this step to the anchor.',
      ambiguous: 'This step could belong to more than one journey.',
    })[value],
  anchorPlacement:
    'This event anchors the journey. Its placement is evaluated separately.',
  modelEstimate: (value: number) =>
    `${Math.round(value * 100).toLocaleString()}% model estimate`,
  estimateHint:
    'Agentrail’s estimate of how likely the link is. It is not a measured accuracy.',
  provenLine: 'Proof',
  inferredLine: 'Inferred',
  conditionalLine: 'Conditional',
  causalLine: 'Causal direction',
  compress: 'Compress gaps',
  compressed: 'Gaps compressed',
  linear: 'Linear time',
  gap: (duration: string) => `No observed events · ${duration}`,
  gapAmongRead: (duration: string) =>
    `No observed events among the steps read · ${duration}`,
  gapHint:
    'A gap does not establish waiting, a retry or inactivity outside the recorded sources.',
  dense: (count: number) => `${count.toLocaleString()} events`,
  exploreGroup: (count: number) =>
    `Inspect group of ${count.toLocaleString()} events`,
  connectionsLimited:
    'Showing up to 200 connections. Select an event to prioritize its connections; all evidence remains in the inspector.',
  search: 'Search recorded events',
  allSources: 'All sources',
  allPlacements: 'All placements',
  region: 'Viewing a timeline group',
  clearRegion: 'Show all events',
  clearFilters: 'Clear event filters',
  noEvents: 'No events match these filters.',
  resultCount: (count: number, total: number) =>
    `${count.toLocaleString()} of ${total.toLocaleString()} events`,
  page: (start: number, end: number, total: number) =>
    `${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`,
  previousPage: 'Previous events',
  nextPage: 'Next events',
  elapsed: 'Elapsed',
  action: 'Recorded action',
  source: 'Source',
  ordering: 'Recorded order',
  timeOrder: 'By time, allowing for clock differences',
  causalOrder: 'By cause: which step started which',
  anchorBasis: (basis: 'principal' | 'earliest') =>
    basis === 'principal'
      ? 'Anchor: first verified principal of the events proven with it'
      : 'Anchor: earliest of the events proven with it',
  placementLabel: 'How it’s linked',
  inspect: (index: number, action: string) =>
    `Inspect event ${index + 1}: ${action}`,
  eventNumber: (index: number) => `Event ${index + 1}`,
  sameGroup: (layer: number) => `Order group ${layer + 1}`,
  sameGroupHint:
    'Events in the same order group have no established order between them.',
  hiddenInReplay: 'Not yet revealed in replay',
  recording: 'What was recorded',
  why: 'Why this event belongs',
  path: 'Path to the anchor',
  connections: 'Connections',
  timing: 'Timing',
  service: 'Service',
  request: 'Request',
  response: 'Response status',
  mcpCall: (method: JourneyMcpMethod) =>
    ({
      'tools/call': 'MCP tool',
      'resources/read': 'MCP resource',
      'prompts/get': 'MCP prompt',
    })[method],
  mcpResult: (failed: boolean | null) =>
    failed === null
      ? 'Result not read'
      : failed
        ? 'The call failed'
        : 'No failure reported',
  sizes: 'Body sizes',
  sizesLine: (request: string, response: string) =>
    `Request ${request} · response ${response}`,
  client: 'MCP client',
  userAgent: 'User agent',
  location: 'Approximate IP location',
  locationHint:
    'The network location of this request, which may be a proxy or hosting provider.',
  duration: 'Recorded duration',
  unknown: 'Not recorded',
  correctedAt: 'Corrected time',
  sourceAt: 'Source time',
  receivedAt: 'Received time',
  clock: 'Clock correction',
  offset: (value: number) => `${value.toLocaleString()} ms`,
  noDuration: 'Point event · no duration recorded',
  noncausal: 'Evidence only · no causal order',
  causal: 'Causal direction recorded',
  status: (status: JourneyVisualLink['status']) =>
    ({
      active: 'Active',
      directional: 'Directional',
      downgraded: 'Downgraded · not proof',
    })[status],
  passed: 'Passed',
  failed: 'Not satisfied',
  noLinks: 'No local connection is recorded for this event.',
  noPath:
    'The available local links do not form a complete path to the anchor.',
  pathUnread: 'The rest of this path is in steps not read yet.',
  alternatives: (count: number) =>
    `${count.toLocaleString()} other accessible ${count === 1 ? 'journey remains' : 'journeys remain'} plausible.`,
  external: (count: number) =>
    `${count.toLocaleString()} connections touch events outside this journey. Their identifiers are not shown here.`,
  rawId: 'Event ID',
  copyId: {
    idle: 'Copy event ID',
    copied: 'Event ID copied',
    failed: 'Could not copy event ID',
  },
  selectedMissing:
    'The selected event is no longer in this journey. Select another event.',
  selectedFurtherOn: 'The selected event is not in the steps read so far.',
  readSteps: (shown: number, total: number) =>
    `Showing the first ${shown.toLocaleString()} of ${total.toLocaleString()} steps`,
  readMore: 'Read more steps',
  readingMore: 'Reading…',
  dismiss: 'Dismiss',
  updateAvailable: 'New journey evidence is available',
  applyUpdate: 'Apply update',
  refresh: 'Refresh',
  refreshing: 'Refreshing…',
  computed: 'Reconstructed',
  stepDescription: (step: InspectedJourneyStep) =>
    step.context.isAnchor ? 'Journey anchor' : 'Observed journey event',
} as const;
