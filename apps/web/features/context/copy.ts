export const contextCopy = {
  organization: 'Organization',
  setup: 'Setup',
  setupNavigation: 'Setup navigation',
  scenarios: 'Scenarios',
  workflows: 'Workflows',
  topics: 'Topics',
  sources: 'Sources',
  runAccess: 'Access',
  tags: 'Tags',
  analytics: 'Analytics',
  executions: 'Executions',
  repositories: 'Repositories',
  integrations: 'Integrations',
  journeys: 'Journeys',
  sessionReplay: 'Session replay',
  alerts: 'Alerts',
  feedback: 'Feedback',
  home: 'Home',
  recommendations: 'Recommendations',
  overview: 'Overview',
  people: 'People',
  settings: 'Settings',
  expandSidebar: 'Expand sidebar',
  collapseSidebar: 'Collapse sidebar',
  loadingOrganizations: 'Loading organizations…',
  retryOrganizations: 'Retry organizations',
  loadingMore: 'Loading more…',
  invitations: 'Invitations',
  account: 'Account',
  navigation: 'Main navigation',
  organizationNavigation: 'Organization navigation',
  skipNavigation: 'Skip to content',
  switching: 'Switching organization…',
  loading: 'Loading your organization…',
  loadingPage: 'Loading page…',
  chooseWorkspace: (name: string) =>
    `Switch workspace (current workspace: ${name})`,
  choose: 'Switch organization',
  more: 'Load more',
  create: 'Create organization',
  noAccess: 'No organization is available',
  noAccessDescription:
    'You can join an organization using an invitation from your email.',
  resolve: 'Continue to Agentrail',
  admin: 'Admin',
  member: 'Member',
  website: 'Website',
  role: 'Your role',
  contextUnavailable: 'Organization unavailable',
  contextRefreshFailed:
    'Organization details could not be refreshed. Your current view is retained.',
  retryContext: 'Refresh organization',
  openSettings: 'Open organization settings',
  // The top bar's information mark after the page title.
  pageIntro: (page: string) => `About ${page}`,
  // Each page's one sentence in its intro card.
  intros: {
    analytics:
      'How agents find, choose and use your product, from test runs and real traffic.',
    recommendations:
      'Problems agents hit in your product during Agentrail’s test runs, with the runs that show each one.',
    workflows:
      'Jobs Agentrail’s own agent tries in your product, so you can see where agents get stuck.',
    executions: 'Every agent run, with its result, journey, logs and cost.',
    agentReadiness:
      'How ready your site is for AI agents, with the checks to fix first.',
    journeys:
      'Each agent’s path through your product, step by step, and where it gave up.',
    sessionReplay: 'Recorded agent runs, played back step by step.',
    alerts: 'Where agents in real traffic stop before finishing a job.',
    settings:
      'One place for the workspace, its people, your own account, and how agents and data reach Agentrail.',
  },
  // The strip above the app: one message at a time, most urgent first.
  banners: {
    label: 'Workspace notices',
    noAgent: 'No coding agent connected',
    connectAgent: 'Connect agent',
    oneMember: 'Workspace has one member',
    oneMemberDetail: 'Runs are only visible to you',
    inviteTeam: 'Invite team',
    sourcesSilent: (count: number) =>
      `${String(count)} ${count === 1 ? 'source' : 'sources'} awaiting first event`,
    sourcesSilentDetail: 'Journeys are incomplete',
    reviewSources: 'Review sources',
    previous: 'Previous notice',
    next: 'Next notice',
  },
  notices: {
    newAlerts: (count: number) =>
      `${String(count)} new ${count === 1 ? 'alert' : 'alerts'}`,
    newAlertsDetail:
      'Agents stopped on your site since you last opened Alerts.',
    newAlertsQuestion:
      'Which agents stopped on my site since I last opened Alerts, and why?',
    sourcesSilent: (count: number) =>
      count === 1
        ? '1 source isn’t sending data'
        : `${String(count)} sources aren’t sending data`,
    sourcesSilentDetail: 'They were added but no event has arrived yet.',
    sourcesSilentQuestion: (count: number) =>
      count === 1
        ? 'Why isn’t my journey source sending data yet?'
        : `Why aren’t my ${String(count)} journey sources sending data yet?`,
    finishSetup: 'Finish setup',
  },
} as const;
