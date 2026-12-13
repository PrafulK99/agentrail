// Every tooltip in the web app, in one place.
//
// How to write one: one or two short sentences, in everyday words. Say what
// the thing shows and how to read it; add why it matters only if it changes
// what the reader does. Use "you" and active verbs. No internal terms
// (pooled, weighted, cohort, series, judged, gate). Numbers and examples
// belong on the screen, not here.

/** A tooltip trigger's accessible name: what it explains. */
export const aboutLabel = (name: string) => `About ${name}`;

// Plain definitions of the terms the screens share. A screen shows the same
// text wherever it names the term.
const glossary = {
  surface:
    'A way agents reach your product, such as your website, docs, API, SDK, CLI or MCP server.',
  journey:
    'One visitor’s path through your docs, site, API and MCP server, rebuilt step by step from what your sources record.',
  run: 'One agent, using one model, working through one scenario from start to finish.',
  scenario:
    'The request an agent receives, written the way a developer would ask it. Each run starts from one scenario.',
  standaloneScenario:
    'A scenario with no workflow. It shows which product agents choose, not whether a job got done.',
  workflow:
    'A job a developer would do with your product, with the steps and the check that say when it is done.',
  job: 'The task a workflow describes, such as sending a first email.',
  reachedJob:
    'Runs where the agent actually used your product for the task. Runs that picked another product, or never started, don’t count.',
  workflowReadiness:
    'Before a workflow’s scenarios run, Agentrail checks the test: doing the job must count as done, and doing nothing must not.',
  readinessScan:
    'A scan of your public site, docs and app that scores how easily agents can find, enter, read and use them.',
  proven:
    'Joined to the journey by a hard link, such as the same session, trace or sign-in.',
  inferred:
    'Joined to the journey by an estimate from timing and fingerprint, not by a hard link.',
  ambiguous:
    'This step could belong to more than one journey, so its place is uncertain.',
  anchor:
    'The step the rest of the journey is joined to: the first step with a verified identity, otherwise the first step.',
  driver:
    'Whether a person or software was using the page at that step, worked out from clicks and typing.',
  edge: 'A small worker on Cloudflare or Vercel in front of your site. It records every request, including from agents that skip JavaScript.',
  browserScript:
    'One line in your pages’ head that records page views and on-page tool calls. It misses agents that never run JavaScript.',
  serverSdk:
    'A Node, Go or Python library in your backend that records the requests your servers answer and the MCP calls they handle.',
  source:
    'Something you install that sends Agentrail journey steps: the browser script, the edge, a server SDK or platform logs.',
  mcp: 'Model Context Protocol: the standard way AI agents connect to a product’s tools. An MCP server offers those tools.',
  webMcp: 'Tools your web pages offer directly to agents running in a browser.',
  cli: 'A command-line tool: a program people and agents run by typing commands in a terminal.',
  api: 'The interface programs call to use your product directly, without the website.',
  sdk: 'A code library developers install to use your API from their own language.',
  httpStatus:
    'The number a server answers with: 200s mean it worked, 400s mean the request was refused, 500s mean the server failed.',
  brandVault:
    'The facts Agentrail holds about your company and products, each with the page it came from.',
  capability:
    'Something your product lets people do, such as sending email. Each workflow is created from one.',
  accessPath:
    'How someone gets in: self-serve sign-up, API key, OAuth, waitlist or sales, and which steps need a person.',
  claim:
    'Something your company says about itself, such as “send your first email in 5 minutes”.',
  marker:
    'A pattern that shows your product is used in code, such as its config file name or GitHub Action.',
  steps:
    'Each action in a run or journey, such as reading a page, running a command or calling a tool.',
  productSteps:
    'Steps that touch your product: its API, CLI, MCP tools, packages, docs pages or web app.',
  tokens:
    'The units AI models count text in. More tokens means more reading and writing, and more cost.',
  p95: '95 of every 100 calls finished within this time.',
  p50: 'Half of calls finished within this time.',
  p99: '99 of every 100 calls finished within this time.',
  scanner:
    'An automated tool that probes servers for security or indexing, not an agent doing a task.',
  persona:
    'A made-up user who answers the agent if it stops to ask a question during a run.',
  heldOut: 'This scenario skips scheduled runs.',
  recheck:
    'Runs the scenarios again on your live product to see whether the problem still happens.',
  tier: 'How established the practice is. Required and Recommended checks count toward the score; Emerging ones show but don’t count.',
  layerDiscovery: 'Discovery: can an agent find you.',
  layerAccess: 'Access: can it get in and understand you.',
  layerUsability: 'Usability: can it use you.',
  layerPayments: 'Payments: can it pay you.',
  finding:
    'One place a check found a problem, with the address and the reason.',
  agentSkill:
    'A set of instructions an agent loads so it knows how to use a product or do a task.',
  platformApp:
    'An app installed inside another platform, such as a GitHub App.',
  plugin:
    'Your MCP server packaged for ChatGPT or Claude, so their users can install it from the directory.',
  directory:
    'Where people find and install plugins: ChatGPT’s plugin directory or Claude’s connector directory.',
  timeLimit:
    'How long after an attempt starts Agentrail waits for your success event before counting it.',
  lateEventAllowance:
    'Extra time to accept events that arrive late before an attempt’s result is final.',
  placement:
    'One spot where you put a feedback invitation, named so you can see which spot brings reports.',
  verifiedAgent:
    'The report was signed by an agent company Agentrail recognises, so the sender is confirmed.',
  signedReport:
    'A report your own server forwards with your project’s secret, so you know it came through you.',
} as const;

export const tooltips = {
  glossary,
  /** What each agent-tool surface is, keyed by the surface the API returns. */
  agentToolSurface: {
    mcp: glossary.mcp,
    webmcp: glossary.webMcp,
    cli: glossary.cli,
    api: glossary.api,
  },
  stepLinks: `Proven: ${glossary.proven} Inferred: ${glossary.inferred} Ambiguous: ${glossary.ambiguous}`,
  analytics: {
    allRuns:
      'The same rate with every run counted equally. If it is far from the average, a few scenarios ran much more often than the rest.',
    pairAtcr:
      'The same rate for one agent and model. Agents are always shown side by side, never added together.',
    notEnoughRuns:
      'Too few runs to give a reliable percentage yet, so you see the counts instead.',
    workflows:
      'The workflows in this view. Their scenarios run on the schedule.',
    atcrChart:
      'Job completion for each week, one line per agent. Click a point to see the runs behind it.',
    choseChart:
      'How often agents chose your product when the request didn’t name it. Hover a point to see the counts.',
    productTable:
      'Each of your products, weakest first. Click one to see its workflows.',
    trend: 'How the rate moved over the period.',
    uncachedInput: 'New text the model read for the first time.',
    cacheRead:
      'Text the model read again from earlier in the run, at a lower price.',
    cacheWrite: 'Text saved so the model can read it again later in the run.',
    reasoning: 'Tokens the model spent thinking before it answered.',
    notFullyPriced:
      'Some model calls have no list price, so this cost is lower than the real one.',
    change:
      'The difference between the last period and the one before it, in percentage points. Empty when either has too few runs.',
    choseColumn:
      'Of the requests that didn’t name your product, how many ended with the agent choosing it.',
    workflowTable:
      'Each workflow in this product, weakest first. Click one to see how far agents got.',
    howFar: 'Each step of the job, and how many agents reached it.',
    didItThrough:
      'The surface agents were using when they finished: API, SDK, docs, MCP server or CLI.',
    perFinishedJob: 'Typical steps and cost for one finished job.',
    whoWins:
      'What agents chose in the end. Switch between requests that didn’t name your product, did name it, or compared it with a competitor.',
    reasonsAgainst:
      'What agents said when they decided not to use your product. Open a quote to see where it was said.',
    effort:
      'What one finished job typically takes, per agent. Token counts differ between providers, so compare agents side by side, not added up.',
    afterDeadEnd:
      'Medians over finished jobs. After a dead end: every step after an error on your product the agent never got past. Repeated: a change made again after it had already worked.',
    mcpSetting:
      'Found: the agent had to discover your MCP server itself, like a real developer. Preinstalled: it was set up before the run.',
    includeInterrupted:
      'Runs that were stopped before they finished are left out unless you include them.',
  },
  /** What each readiness layer asks, keyed by the layer the API returns. */
  readinessLayer: {
    discovery: glossary.layerDiscovery,
    access: glossary.layerAccess,
    usability: glossary.layerUsability,
    payments: glossary.layerPayments,
  },
  readiness: {
    grade: 'A letter for the score, from A+ (Leading) to F (Unusable).',
    pagesRendered:
      'Pages Agentrail opened in a real browser because their text only appears after JavaScript runs.',
    downloadSkill:
      'A folder of instructions your coding agent loads to fix these findings.',
  },
  /** What each way of knowing who an actor is means, keyed by the basis the API returns. */
  actorBasis: {
    verified:
      'A check confirmed who it is, such as a signature from the agent’s company or a checked sign-in.',
    declared: 'It named itself, and nothing checked it.',
    observed:
      'Its clicks and typing suggest it, but nothing named or checked it.',
  },
  /** What each kind of journey source is, keyed by the kind the API returns. */
  sourceKind: {
    browser: glossary.browserScript,
    edge: glossary.edge,
    node: glossary.serverSdk,
  },
  /** What a kind of journey step is, for the kinds that need one. */
  stepKind: {
    'http.discovery':
      'The agent read a file that describes your service to agents, such as llms.txt.',
    'agent.tool.executed': glossary.webMcp,
  } as Readonly<Record<string, string>>,
  journeys: {
    collectorEndpoint: 'The address your servers send their events to.',
  },
  /** What a kind of Brand Vault fact is, for the kinds that need one. */
  vaultKind: {
    capability: glossary.capability,
    claim: glossary.claim,
    marker: glossary.marker,
    access_path: glossary.accessPath,
  } as Readonly<Record<string, string>>,
  /** What a report's sender status means, for the statuses that need one. */
  feedbackProvenance: {
    customer: glossary.signedReport,
    verified_agent: glossary.verifiedAgent,
  } as Readonly<Record<string, string>>,
  feedback: {
    signedOnly:
      'This project accepts only reports your own servers sign. The hosted form is off.',
  },
  /** The term each Getting started step explains, keyed by the step the API returns. */
  getStartedStep: {
    research: glossary.surface,
    every_request: glossary.edge,
    browser_script: glossary.browserScript,
    servers: glossary.serverSdk,
    mcp_calls: glossary.mcp,
    readiness_scan: glossary.readinessScan,
    feedback_setup: glossary.placement,
    own_agent: glossary.cli,
  } as Readonly<Record<string, string>>,
  plugins: {
    submissionCheck:
      'Checks your MCP server against the directory’s rules before you submit it.',
    submissionPack:
      'Everything the directory asks for when you submit, drafted from your Brand Vault.',
    productionTracking:
      'Counts how many workflow attempts in observed traffic finish, using events your backend sends.',
    completedEventually:
      'Finished, but after the time limit, so not counted as finished in time.',
    businessEvent:
      'An event your backend sends when something meaningful happens, such as an email sent.',
    operationNamespace:
      'A shared name for the backend sources that report the same kind of attempt.',
  },
  alerts: {
    replay:
      'Agentrail reruns the job with the same agent and model to see where and why it stops.',
  },
  executions: {
    attempt:
      'If a run fails on Agentrail’s side, it is tried again. Pick an attempt to see it.',
    connectionClosed:
      'The connection was closed before Agentrail could read it, so its content isn’t shown.',
  },
  prChecks: {
    draftedFiles:
      'agentrail.yml files Agentrail wrote for your repositories. Each lists which workflows and agents to test on every pull request.',
    neutral:
      'Something stopped the comparison, such as no preview build. Nothing failed.',
    skipped:
      'Nothing to test, such as no agentrail.yml or no change agents can see.',
    baseBuild:
      'Your site or package as it is on the branch this pull request merges into.',
    prBuild:
      'The preview of your site or package built from this pull request.',
  },
  run: {
    verdict:
      'What this run’s record shows. The Result tab lists every check and the log step behind it.',
    stepsReached:
      'How many of the workflow’s steps the agent got to. Reaching every step does not mean the job was done: the deciding check says whether it was.',
    decidingSignal: 'The check that settled whether the job was done.',
  },
  workflows: {
    page: 'Each workflow is a job a developer would do with one of your products, plus the scenarios agents receive. Results are in Analytics.',
    gotItDone:
      'How often agents finished this job, of the runs that reached it, over the last 4 weeks.',
    asks: 'Product not named: the scenario doesn’t name your product. Product named: it does. Head-to-head: it names your product and one competitor.',
    unassigned:
      'Scenarios that aren’t part of any workflow. They still run on their own. Edit or delete them here.',
  },
} as const;
