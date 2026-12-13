import type { GetStartedReason, GetStartedStepId } from '@agentrail/contracts';

/** What each step is, what it gives the workspace, and where it is done. */
const steps: Record<
  GetStartedStepId,
  { title: string; gives: string; open: string }
> = {
  research: {
    title: 'Research your company',
    gives:
      'Research fills your Brand Vault with your company, its products and the surfaces agents use. Those surfaces decide which steps below apply.',
    open: 'Open Brand Vault',
  },
  github: {
    title: 'Connect GitHub',
    gives:
      'Connecting GitHub lets Agentrail read your repositories and open pull requests. Recommended.',
    open: 'Open Integrations',
  },
  every_request: {
    title: 'Record every request',
    gives:
      "An edge, or your platform's logs, records every request, including those from agents that never run JavaScript.",
    open: 'Open journey settings',
  },
  browser_script: {
    title: 'Add the browser script',
    gives:
      'The browser script records what people and browser agents do on your website.',
    open: 'Open journey settings',
  },
  servers: {
    title: 'Add your servers',
    gives:
      'A server SDK records the requests your servers answer, so a journey shows what each one returned.',
    open: 'Open journey settings',
  },
  sign_in: {
    title: 'Record sign-in',
    gives:
      'Recording sign-in links an agent’s visit to the account it signed in with.',
    open: 'Open journey settings',
  },
  mcp_calls: {
    title: 'Record MCP calls',
    gives:
      'Recording MCP calls shows which tools agents call on your MCP server.',
    open: 'Open journey settings',
  },
  readiness_scan: {
    title: 'Run a readiness scan',
    gives:
      'A readiness scan checks how well agents can find, read and use your product.',
    open: 'Open Agent readiness',
  },
  feedback_setup: {
    title: 'Set up agent feedback',
    gives:
      'Agent feedback puts a short invitation where agents get stuck, so they can tell you what blocked them.',
    open: 'Open Feedback',
  },
  test_report: {
    title: 'Send a test report',
    gives:
      'A test report checks that agents’ reports reach your inbox. It is labelled Test and left out of every count.',
    open: 'Open Feedback',
  },
  own_agent: {
    title: 'Connect your own agent',
    gives:
      'Connecting your own agent lets it read Agentrail for you, through MCP or the CLI. This step is done after its first call.',
    open: 'Open Agents',
  },
};

/** Why a step needs attention, or why it does not apply here. */
const reasons: Record<GetStartedReason, string> = {
  no_web_surface: 'Your Brand Vault lists no website or web app.',
  no_server_surface:
    'Your Brand Vault lists no API, web app, sign-up or MCP server.',
  no_sign_in_surface: 'Your Brand Vault lists no sign-up or web app.',
  no_mcp_server: 'Your Brand Vault lists no MCP server.',
  agent_access_off: 'Your organization does not allow agent access.',
  readiness_off: 'Agent readiness is off for this workspace.',
  research_failed: 'The newest research run failed.',
  browser_only:
    'Only the browser script has sent events, so agents that never run JavaScript leave no steps.',
  github_paused: 'GitHub paused the connection.',
};

/** Waiting, said for the step it is: what has started, and what has not come. */
const waiting: Partial<Record<GetStartedStepId, string>> = {
  research: 'Research is running.',
  readiness_scan: 'The first scan is running.',
  feedback_setup:
    'A project is accepting reports. Name a placement, or wait for its first real report.',
};

/** The term a step's tooltip explains, named for a screen reader. */
const terms: Partial<Record<GetStartedStepId, string>> = {
  research: 'surfaces',
  every_request: 'the edge',
  browser_script: 'the browser script',
  servers: 'a server SDK',
  mcp_calls: 'MCP',
  readiness_scan: 'a readiness scan',
  feedback_setup: 'a placement',
  own_agent: 'the CLI',
};

export const getStartedCopy = {
  navigation: 'Getting started',
  terms,
  welcome: (firstName: string | null, organization: string) =>
    firstName
      ? `Welcome to ${organization}, ${firstName}`
      : `Welcome to ${organization}`,
  description:
    'What is left to install or connect after Setup. Each step is worked out from what the workspace already has.',
  stepOf: (index: number, total: number) =>
    `Step ${String(index)} of ${String(total)}`,
  loading: 'Loading the Getting started checklist',
  steps,
  reasons,
  waiting,
  waitingForEvent: 'Installed. Waiting for its first event.',
  done: 'Done.',
  toDo: 'Not started.',
  progress: (done: number, total: number) =>
    `${String(done)} of ${String(total)} done`,
  // Beside the sidebar bar. The header's name still says "N of M done".
  sidebarFraction: (done: number, total: number) =>
    `${String(done)}/${String(total)}`,
  stepList: 'Steps',
  adminSetsUp: 'An Admin sets this up.',
  pendingResearch: 'Waiting on research',
  pendingResearchHint:
    'Your Brand Vault decides whether these apply, once research publishes it.',
  notNeeded: 'Not needed',
  sidebarTooltip: (done: number, total: number) =>
    `Getting started, ${String(done)} of ${String(total)} done`,
  needAttention: (count: number) =>
    `${String(count)} ${count === 1 ? 'needs' : 'need'} attention`,
  // The header's name, in icon mode too: the visible text, said in full.
  sidebarLabel: (done: number, total: number, attention: number) =>
    attention > 0
      ? `Getting started, ${String(done)} of ${String(total)} done, ${String(attention)} ${attention === 1 ? 'needs' : 'need'} attention`
      : `Getting started, ${String(done)} of ${String(total)} done`,
  sidebarStep: (title: string, state: string) => `${title}, ${state}`,
  sidebarSteps: 'Getting started steps',
  collapse: 'Collapse Getting started',
  expand: 'Expand Getting started',
  sidebarUnavailable: 'The Getting started checklist could not be read.',
  correctInBrandVault: 'Correct it in the Brand Vault',
  openReadinessSettings: 'Open readiness settings',
};
