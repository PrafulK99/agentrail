export const settingsCopy = {
  title: 'Settings',
  navigation: 'Settings navigation',
  scrollLeft: 'Scroll settings tabs left',
  scrollRight: 'Scroll settings tabs right',
  personal: 'Personal',
  overview: 'Overview',
  general: 'General',
  members: 'Members',
  account: 'Account',
  usage: 'Usage',
  agents: 'Agents',
  apiKeys: 'API keys',
  invitations: 'Invitations',
  invitationsHint: 'Workspaces that have invited you.',
  noPendingInvitations: 'No pending invitations.',
  loadingInvitations: 'Loading invitations…',
  pendingInvitations: (count: number) =>
    count === 1
      ? '1 pending invitation.'
      : `${String(count)} pending invitations.`,
  profile: 'Profile',
  profileHint: 'Your name and email come from your sign-in account.',
  loadingEmail: 'Loading email…',
  profileUnavailable: 'Your profile could not be loaded.',
  appearance: 'Appearance',
  appearanceHint: 'How Agentrail looks on this device.',
  theme: 'Theme',
  light: 'Light',
  dark: 'Dark',
  system: 'System',
  invite: 'Invite someone',
  inviteHint: 'Invite teammates to Agentrail.',
  loadingInviteCode: 'Loading your invite code…',
  createInviteCode: 'Get my invite code',
  creatingInviteCode: 'Getting your code…',
  copyInviteCode: 'Copy',
  inviteCodeCopied: 'Invite code copied.',
  inviteCodeCopyFailed:
    'Could not copy: the browser refused access to the clipboard.',
  inviteCodeRedemptions: (count: number) =>
    count === 0
      ? 'Nobody has joined with it yet.'
      : count === 1
        ? 'One person has joined with it.'
        : `${String(count)} people have joined with it.`,
  alertEmails: 'Email me journey alerts',
  alertEmailsHint: 'Journey alerts and daily summary.',
  loadingAlertEmails: 'Loading your email setting…',
  alertEmailsUnavailable: 'Your email setting could not be loaded.',
  session: 'Session',
  sessionHint: 'Sign out of Agentrail on this device.',
  manage: 'Manage',
  // The filter drawer and toolbar every Settings table shares.
  filter: 'Filter',
  filterActive: (count: number) =>
    count === 1 ? '1 filter applied' : `${String(count)} filters applied`,
  filtersTitle: 'Filters',
  reset: 'Reset',
  showResults: 'Show results',
  clearFilters: 'Clear filters',
  // The Overview tab: the workspace, then what needs someone.
  workspaceFacts: (domain: string, members: number | undefined) =>
    members === undefined
      ? domain
      : `${domain} · ${String(members)} ${members === 1 ? 'member' : 'members'}`,
  youAre: { admin: "You're an admin", member: "You're a member" },
  loadingOverview: 'Loading the workspace overview…',
  overviewUnavailable: 'What needs you could not be loaded.',
  overviewRefreshFailed:
    'What needs you could not be refreshed. Showing what was last loaded.',
  needsYou: (count: number) => `Needs you ${String(count)}`,
  needsYouHeading: 'Needs you',
  allSet: 'All set',
  overviewRows: {
    general: {
      title: 'General',
      done: 'Workspace name and website',
      status: 'Set',
    },
    account: {
      title: 'Account',
      done: 'Your profile, theme and emails',
      status: 'Signed in',
    },
    members: {
      title: 'Members',
      pending: (count: number) =>
        count === 1
          ? '1 invitation not accepted yet'
          : `${String(count)} invitations not accepted yet`,
      action: 'Resend invite',
      done: 'Everyone invited has joined',
      status: 'All joined',
    },
    agents: {
      title: 'Agents',
      none: 'No coding agent connected',
      action: 'Connect',
      connected: (count: number) =>
        count === 1 ? '1 agent connected' : `${String(count)} agents connected`,
      status: 'Connected',
    },
    sources: {
      title: 'Sources',
      none: 'No source sends journeys yet',
      add: 'Add a source',
      waiting: (count: number) =>
        count === 1
          ? '1 source waiting for its first event'
          : `${String(count)} sources waiting for their first event`,
      action: 'Finish setup',
      receiving: (count: number) =>
        count === 1
          ? '1 source receiving events'
          : `${String(count)} sources receiving events`,
      status: 'Receiving',
    },
    plugins: {
      title: 'Plugins',
      none: 'No plugin registered',
      action: 'Register plugin',
      registered: (count: number) =>
        count === 1
          ? '1 plugin registered'
          : `${String(count)} plugins registered`,
      status: 'Registered',
    },
    feedback: {
      title: 'Feedback',
      none: 'No feedback project yet',
      action: 'New project',
      projects: (count: number) =>
        count === 1 ? '1 project' : `${String(count)} projects`,
      status: 'Accepting',
    },
  },
  visitWebsite: (website: string) => `Visit ${website} in a new tab`,
} as const;
