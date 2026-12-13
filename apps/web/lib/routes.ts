export const routes = {
  topicAnalytics: (id: string) =>
    `/analytics?topic=${encodeURIComponent(id)}&lens=choice`,
  home: '/',
  productHome: '/home',
  // The steps left after Setup, with one selected by `?step=`.
  getStarted: '/getting-started',
  getStartedStep: (step: string) =>
    `/getting-started?${new URLSearchParams({ step }).toString()}`,
  recommendations: '/recommendations',
  // One recommendation, open as the detail page on the list.
  recommendation: (id: string) =>
    `/recommendations?recommendation=${encodeURIComponent(id)}`,
  overview: '/organization/overview',
  agentReadiness: '/agent-readiness',
  agentReadinessScan: (scanId: string) =>
    `/agent-readiness/scans/${encodeURIComponent(scanId)}`,
  // A scan's page opened on one of its checks.
  agentReadinessScanCheck: (scanId: string, check: string) =>
    `/agent-readiness/scans/${encodeURIComponent(scanId)}?${new URLSearchParams({ check }).toString()}`,
  agentReadinessResourceMap: (scanId: string) =>
    `/agent-readiness/scans/${encodeURIComponent(scanId)}/map`,
  agentReadinessSettings: '/agent-readiness/settings',
  journeys: '/journeys',
  sessionReplay: '/session-replay',
  sessionReplayRun: (runId: string, attempt?: number) =>
    `/session-replay/${encodeURIComponent(runId)}${attempt === undefined ? '' : `?${new URLSearchParams({ attempt: String(attempt) }).toString()}`}`,
  alerts: '/alerts',
  // SDK setup across repositories. Where setup is not available it goes on
  // to the Settings tab.
  journeysSetup: '/journeys/setup',
  journey: (journeyId: string) => `/journeys/${encodeURIComponent(journeyId)}`,
  // Settings › Feedback; one project's page stays at its own route.
  feedback: '/organization/feedback',
  feedbackProject: (projectId: string) =>
    `/feedback/${encodeURIComponent(projectId)}`,
  agentReadinessComparison: (from: string, to: string) =>
    `/agent-readiness/compare?${new URLSearchParams({ from, to }).toString()}`,
  brandVault: '/brand-vault',
  vaultCompetitors: '/brand-vault?section=competitors',

  scenarios: '/scenarios',
  workflow: (id: string) => `/workflows?workflow=${encodeURIComponent(id)}`,
  scenarioAnalytics: (id: string) =>
    `/analytics?${new URLSearchParams({ scenario: id }).toString()}`,
  workflows: '/workflows',
  // Settings › Plugins; one plugin's page stays at its own route.
  plugins: '/organization/plugins',
  plugin: (id: string) => `/plugins/${encodeURIComponent(id)}`,
  workflowAttempt: (id: string) =>
    `/workflow-attempts/${encodeURIComponent(id)}`,
  topics: '/topics',
  tags: '/tags',
  // Settings › Sources, which also holds what Journeys settings did.
  sources: '/organization/sources',
  // What agents sign in with during runs. `/access` is the invite-code gate.
  runAccess: '/run-access',
  analytics: '/analytics',
  competitorAnalytics: '/analytics?view=competitors',
  // Analytics › Agent effort, where the old Product steps tab moved.
  effortAnalytics: '/analytics?view=effort',
  // Analytics' agent tools view, on one surface's tab (MCP when none is named).
  agentToolAnalytics: (surface?: 'mcp' | 'webmcp' | 'cli' | 'api') =>
    `/analytics?${new URLSearchParams({ view: 'agent-tools', ...(surface && surface !== 'mcp' ? { surface } : {}) }).toString()}`,
  productAnalytics: (productKey: string) =>
    `/analytics?${new URLSearchParams({ product: productKey }).toString()}`,
  workflowAnalytics: (workflowId: string) =>
    `/analytics?workflow=${encodeURIComponent(workflowId)}`,
  executions: '/executions',
  repositories: '/repositories',
  // The old settings page; it now opens the list with the dialog open.
  executionSettings: '/executions/settings',
  executionsWithSettings: '/executions?settings=1',
  execution: (runId: string) => `/executions/${encodeURIComponent(runId)}`,
  // A run's Journey tab, optionally pinned to one attempt.
  executionJourney: (runId: string, attempt?: number) =>
    `/executions/${encodeURIComponent(runId)}?${new URLSearchParams(
      attempt === undefined
        ? { tab: 'journey' }
        : { tab: 'journey', attempt: String(attempt) },
    ).toString()}`,
  // One attempt's recording, played back on its run's Journey tab.
  executionRecording: (runId: string, attempt: number) =>
    `/executions/${encodeURIComponent(runId)}?${new URLSearchParams({ tab: 'journey', attempt: String(attempt) }).toString()}`,
  // A run's log, opened at one step.
  // A step of one attempt's log; without the attempt, the current one's.
  executionStep: (runId: string, step: number, attempt?: number) =>
    `/executions/${encodeURIComponent(runId)}?${attempt === undefined ? '' : `attempt=${String(attempt)}&`}step=${String(step)}`,
  prChecks: '/pr-checks',
  prCheckFile: (repository: string) =>
    `/pr-checks/check-file?${new URLSearchParams({ repository }).toString()}`,
  prCheck: (checkId: string) => `/pr-checks/${encodeURIComponent(checkId)}`,
  onboarding: '/onboarding',
  // The workspace form while an organization is already selected.
  onboardingNew: '/onboarding?new=1',
  access: '/access',
  organization: '/organization',
  members: '/organization/members',
  integrations: '/integrations',
  // Where a vendor sends the Admin back; the API names it as its redirect.
  integrationsCallback: (provider: string) =>
    `/integrations/callback/${encodeURIComponent(provider)}`,
  account: '/account',
  agents: '/account/agents',
  apiKeys: '/account/api-keys',
  invitations: '/invitations',
  acceptInvitation: '/invitations/accept',
  completeInvitation: '/invitations/complete',
  resolveAcceptedInvitation: '/invitations/complete?resolve=1',
  // Approving an MCP host or the CLI. `/connect/resume` returns to the
  // approval a sign-in, sign-up or setup set out from.
  connect: (request: string) =>
    `/connect?${new URLSearchParams({ request }).toString()}`,
  resumeConnect: '/connect/resume',
  login: '/login',
  signup: '/signup',
  resetPassword: '/reset-password',
  resetPasswordOpen: '/reset-password/open',
  authError: '/auth/error',
} as const;
