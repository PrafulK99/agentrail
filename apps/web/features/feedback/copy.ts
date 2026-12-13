import type {
  FeedbackRedactionKind,
  FeedbackReport,
} from '@agentrail/contracts';

type FeedbackProvenance = FeedbackReport['provenance'];

const PROVENANCE: Record<FeedbackProvenance, string> = {
  customer: 'Sent by your servers',
  verified_agent: 'Verified agent',
  unverified: 'Unverified',
};

const SECRET_NONE_LISTED = 'No new secret is listed';

const REDACTION: Record<FeedbackRedactionKind, string> = {
  private_key: 'private key',
  bearer_token: 'bearer token',
  jwt: 'JWT',
  api_key: 'API key',
  assigned_secret: 'password or secret',
};

const OUTCOME: Record<NonNullable<FeedbackReport['outcome']>, string> = {
  succeeded: 'Succeeded',
  friction: 'Friction',
  blocked: 'Blocked',
};

const CATEGORY: Record<NonNullable<FeedbackReport['category']>, string> = {
  documentation: 'Documentation',
  missing_capability: 'Missing capability',
  error: 'Error',
  confusing_output: 'Confusing output',
  access: 'Access',
  other: 'Other',
};

const SURFACE: Record<NonNullable<FeedbackReport['surface']>, string> = {
  web: 'Website',
  api: 'API',
  mcp: 'MCP server',
  cli: 'CLI',
  other: 'Other',
};

const ROUTE: Record<FeedbackReport['route'], string> = {
  hosted_form: 'The hosted page’s form',
  endpoint: 'Sent straight to the project’s address',
  forwarded: 'Forwarded by your servers, signed',
};

export const feedbackCopy = {
  title: 'Feedback',
  description:
    'Agents using your product report where they got stuck. Each project has its own page and address for those reports.',
  // The list
  loading: 'Loading feedback projects…',
  unavailable: 'Feedback projects could not be loaded.',
  unavailableTitle: 'Couldn’t load feedback projects',
  unavailableDetail:
    'Something went wrong on our side. Nothing was lost; try again in a moment.',
  refreshFailed:
    'Feedback projects could not be refreshed. Showing the last loaded list.',
  empty: 'No feedback projects yet',
  emptyAdmin:
    'Create a project to get a hosted page and an address agents can send reports to when they get stuck.',
  emptyMember: 'An Admin can create one.',
  add: 'New project',
  loadingMore: 'Loading…',
  searchProjects: 'Search projects',
  statusFilter: 'Status',
  statusAll: 'Any status',
  projectCount: (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? 'project' : 'projects'}`,
  noMatches: 'No projects match.',
  hostedPageHelp:
    'The public page agents open to send you a report. Link to it from help pages and error messages.',
  hostedPageHelpLabel: 'About the hosted page',
  openProject: (name: string) => `Open ${name}`,
  nextStepEyebrow: 'Next step',
  setUpInvitations: 'Set up invitations',
  columns: {
    project: 'Project',
    hostedPage: 'Hosted page',
    status: 'Status',
    created: 'Created',
  },
  name: 'Project name',
  address: 'Address',
  // States
  accepting: 'Accepting',
  paused: 'Paused',
  suspended: 'Suspended by Agentrail',
  signedOnly: 'Signed only',
  // Create and edit
  createTitle: 'New feedback project',
  editTitle: 'Edit feedback project',
  slug: 'Address',
  slugHelpLabel: 'About the address',
  slugHint:
    'Lowercase letters, digits and hyphens. It becomes the project’s page address, and it can’t change once the first report arrives.',
  slugFixed:
    'This address is fixed: the project has received reports, and anyone who saved it must keep reaching it.',
  invitation: 'Invitation text',
  invitationStepHint:
    'What the page says to an agent before it writes; leave empty for the default.',
  saveInvitation: 'Save invitation',
  invitationSaved: 'Invitation text saved.',
  surfacesLabel: 'Where agents meet you',
  surfaceFilter: 'Where agents meet you',
  anySurface: 'Anywhere',
  projectSurface: (surface: 'web' | 'api' | 'mcp' | 'cli') =>
    ({ web: 'Website', api: 'API', mcp: 'MCP server', cli: 'CLI' })[surface],
  invalidName: 'Enter a name up to 200 characters, without links.',
  invalidSlug:
    'Use 3 to 40 lowercase letters, digits and hyphens, starting with a letter.',
  invalidInvitation: 'Use up to 300 characters of plain text, without links.',
  create: 'Create project',
  save: 'Save changes',
  saving: 'Saving…',
  cancel: 'Cancel',
  createdToast: 'Feedback project created.',
  updatedToast: 'Feedback project updated.',
  // The project page
  loadingPage: 'Loading the feedback project…',
  pageUnavailable: 'This feedback project could not be loaded.',
  pageRefreshFailed:
    'This project could not be refreshed. Showing what was last loaded.',
  backToList: 'All projects',
  edit: 'Edit project',
  moreActions: (name: string) => `More actions for ${name}`,
  pause: 'Pause',
  resume: 'Resume',
  pausing: 'Pausing…',
  resuming: 'Resuming…',
  pausedToast: 'Project paused. It refuses reports until you resume it.',
  resumedToast: 'Project resumed. It accepts reports again.',
  resumedSuspendedToast:
    'Project resumed, but Agentrail’s suspension still keeps it from accepting reports.',
  deleteProject: 'Delete project',
  deleteTitle: 'Delete this feedback project?',
  deleteDescription:
    'Its page and address stop answering, and it leaves every list. Its reports are kept but no longer shown, and its address is never given to another project.',
  confirmDelete: 'Delete project',
  deleting: 'Deleting…',
  deletedToast: 'Feedback project deleted.',
  suspendedTitle: 'Agentrail suspended this project',
  suspendedBody:
    'It refuses reports as if it were paused, whatever its own setting. Only Agentrail can lift a suspension; contact support if you think it is a mistake.',
  limitTitle: 'This project reached its report limit',
  limitBody: (
    refused: number,
    latestHour: string,
    limits: { perHour: number; perDay: number },
  ) =>
    `${refused.toLocaleString()} ${refused === 1 ? 'report was' : 'reports were'} refused in the last 7 days, most recently in the hour from ${latestHour}. Its limits are ${limits.perHour.toLocaleString()} reports an hour and ${limits.perDay.toLocaleString()} a day; contact Agentrail to raise them.`,
  // Addresses
  setup: 'Setup',
  settings: 'Settings',
  settingsMember:
    'An Admin changes signed reports for this project, and can delete it.',
  yourAddresses: 'Your addresses',
  addresses: 'Addresses',
  copyWord: 'Copy',
  copyPrompt: 'Copy prompt',
  copyThePrompt: 'Copy the prompt',
  pageUrl: 'Hosted page',
  pageUrlHint: 'Link to it from your help pages and error messages.',
  cardUrl: 'Project card',
  cardUrlHint: 'What an agent reads to learn how to send a report.',
  collectionUrl: 'Collection endpoint',
  collectionUrlHint: 'Where a report is sent as JSON.',
  copyLabels: (what: string) => ({
    idle: `Copy the ${what}`,
    copied: `${what} copied`,
    failed: `Could not copy the ${what}`,
  }),
  // Test reports
  testReport: 'Test your setup',
  testReportHint:
    'A report marked as a test is labelled Test in Reports and left out of every count. It fixes the address like any report, so send one once the address is final.',
  sendTestReport: 'Send a test report',
  opensInNewTab: ' (opens in a new tab)',
  copyTestPrompt: 'Copy test prompt',
  testPromptLabels: {
    idle: 'Copy test prompt, which sends a test report through each kit you installed',
    copied: 'Test prompt copied',
    failed: 'Could not copy the test prompt',
  },
  testBadge: 'Test',
  // Integration kits
  kits: 'Invite agents to report',
  kitSurfaceGroup: 'Where the invitation goes',
  handToAgent: 'Hand it to your coding agent',
  fastest: 'Fastest',
  showFullPrompt: 'Show full prompt',
  showLessPrompt: 'Show less',
  orSnippets: 'Or add each snippet yourself',
  inviteLabel: (label: string) => `?invite=${label}`,
  kitSurface: (surface: 'website' | 'api' | 'mcp' | 'cli') =>
    ({ website: 'Website', api: 'API', mcp: 'MCP server', cli: 'CLI' })[
      surface
    ],
  kitPrompt: 'Prompt for your coding agent',
  kitPlacementFor: (moment: string) => `Placement for ${moment}`,
  placements: 'Track placements',
  placementsLoading: 'Loading placements…',
  placementsUnavailable: 'Placements could not be loaded.',
  noPlacements: 'No placements yet.',
  noPlacementsAdmin:
    'No placements yet. Add one above, or pick a label from the kits.',
  placementLabel: 'Label',
  placementViews: 'Page views',
  placementFirstReport: 'First report',
  placementStatus: 'Status',
  noneYet: 'None yet',
  placementQuiet: 'Quiet',
  placementQuietHint:
    'No view or report in 7 days: move this invitation closer to where agents fail, such as error responses.',
  placementReporting: 'Bringing reports',
  placementViewed: 'Bringing views',
  placementWaiting: 'Waiting for its first view',
  placementPlaceholder: 'e.g. pricing_page',
  addPlacement: 'Add placement',
  kitPlacements: 'From the kits',
  placementAdded: (label: string) => `Placement ${label} named.`,
  remove: 'Remove',
  removeLabel: (label: string) => `Remove the placement ${label}`,
  removeTitle: (label: string) => `Remove the placement ${label}?`,
  removeDescription:
    'Its views stop being counted and it leaves this list. Reports that named it keep the label.',
  confirmRemove: 'Remove placement',
  removing: 'Removing…',
  placementRemoved: 'Placement removed.',
  kit: {
    signedOnlyWebsite:
      'This project accepts only signed reports, so a link to its page would lead agents nowhere: its page has no form. Invite them through your API or MCP server instead, whose handlers sign what they send.',
    signedOnlyCli:
      'This project accepts only signed reports, and a CLI has no server to sign them. Invite agents through your API or MCP server instead.',
    websiteDocs: {
      title: 'Help pages and documentation footers',
      where: 'In the footer of help and documentation pages.',
    },
    websiteDeadEnds: {
      title: 'Dead ends',
      where:
        'On the 404 page, unexpected-error pages and empty search results; not on sign-in or rate-limit pages.',
    },
    websiteLlms: { title: 'llms.txt', where: 'One line in your llms.txt.' },
    apiDocs: {
      title: 'Documentation block',
      where: 'In your API reference or getting-started guide.',
    },
    apiErrors: {
      title: 'Server errors',
      where: (label: string) =>
        `A field on server errors (5xx), with the label ${label}. Never on validation errors, sign-in failures, rate limits or successful answers.`,
    },
    apiMissing: {
      title: 'Unknown routes',
      where: (label: string) =>
        `A field on unknown routes or methods (404/405), with the label ${label}.`,
    },
    apiForwarding: (secret: string) => ({
      title: 'Forwarding signed reports (TypeScript)',
      where: `On your server, to forward a report an agent sends you, with the request it is about. An Admin creates a signing secret on this page; set it as ${secret}, and your version as APP_VERSION.`,
    }),
    mcpDefinition: {
      title: 'Tool definition',
      where:
        'The complete tool, with the input schema the report accepts from an agent.',
    },
    mcpHandler: (language: string, sdk: string, secret: string) => ({
      title: `Handler (${language})`,
      where: `With ${sdk}. An Admin creates a signing secret on this page; set it as ${secret}, and your version as APP_VERSION.`,
    }),
    mcpInstructions: {
      title: 'Server instructions',
      where: "One line in your MCP server's instructions.",
    },
    mcpErrors: {
      title: 'Unexpected errors',
      where: (label: string) =>
        `One line added to tool results for unexpected errors, naming the label ${label}. Never on validation errors, sign-in failures or rate limits.`,
    },
    cliHelp: {
      title: 'Help footer',
      where: 'At the end of the main --help output.',
    },
    cliErrors: {
      title: 'Unexpected-error footer',
      where: (label: string) =>
        `After the message of an unexpected error or crash, with the label ${label}; not after usage errors.`,
    },
  },
  kitCode: (title: string) => `${title}, as code`,
  kitPromptHint:
    'Paste it into Claude Code, Codex or any coding agent working in your repository.',
  // Signed reports
  signed: 'Signed reports',
  signedDescription:
    'Your servers or MCP tool can forward reports signed with a secret. Signed reports show as sent by your servers and can carry metadata.',
  signedOnlyLabel: 'Accept only signed reports',
  signedOnlyHint:
    'The hosted form and unsigned reports are refused. Agents report through your own servers.',
  signedOnlyOn: 'On',
  signedOnlyOff: 'Off',
  signedOnlyOnToast: 'The project accepts only signed reports now.',
  signedOnlyOffToast: 'The project accepts unsigned reports again.',
  secrets: 'Signing secrets',
  secretsHint:
    'Up to two at a time, so you can rotate without a gap. Only the last characters are shown.',
  secretsLoading: 'Loading signing secrets…',
  secretsUnavailable: 'Signing secrets could not be loaded.',
  noSecrets: 'No signing secrets yet.',
  secretHint: (hint: string) => `…${hint}`,
  secretCreatedAt: 'Created',
  newSecret: 'Create secret',
  creatingSecret: 'Creating…',
  secretTitle: 'Your new signing secret',
  secretBody:
    'Copy it now and keep it on your servers. Agentrail never shows it again; if it is lost, create another and revoke this one.',
  secretLabel: 'Signing secret',
  secretDone: 'I have copied it',
  secretUnconfirmed: `The secret may have been created, but its value did not arrive and can never be shown. If a new secret is listed, revoke it, then create another. If none is, choose "${SECRET_NONE_LISTED}" and create one.`,
  secretNoneListed: SECRET_NONE_LISTED,
  revoke: 'Revoke',
  revokeLabel: (hint: string) => `Revoke the secret ending ${hint}`,
  revokeTitle: 'Revoke this signing secret?',
  revokeDescription:
    'Reports signed with it are refused from now on. Anything still using it must switch to another secret first.',
  confirmRevoke: 'Revoke secret',
  revoking: 'Revoking…',
  revokedToast: 'Signing secret revoked.',
  // Reports
  reports: 'Reports',
  reportsLoading: 'Loading reports…',
  reportsUnavailable: 'Reports could not be loaded.',
  reportsRefreshFailed:
    'Reports could not be refreshed. Showing the last loaded list.',
  noReports: 'No reports yet',
  noReportsHint:
    'Reports show up here, newest first, once an agent reaches one of your invitations.',
  projectBriefMeta: (name: string) => `${name} project`,
  projectNextStep:
    'No reports yet, because agents have not seen an invitation. Hand the Website prompt to your coding agent to add one to your docs, 404 pages and llms.txt.',
  moreReports: 'Load more reports',
  received: 'Received',
  repeats: (count: number) =>
    count === 1 ? 'Sent once more' : `Sent ${String(count)} more times`,
  details: 'Details',
  detailsLabel: (receivedAt: string) =>
    `Details of the report received ${receivedAt}`,
  goal: 'What the agent was doing',
  reference: 'What it was using',
  productVersion: 'Product version',
  requestReference: 'Request reference',
  invite: 'Placement',
  agent: 'Agent',
  surfaceLabel: 'Surface',
  selfReported: 'self-reported',
  route: 'How it arrived',
  provenance: 'Who sent it',
  redactions: 'Credentials removed',
  redactionsList: (kinds: readonly FeedbackRedactionKind[]) =>
    kinds.map((kind) => REDACTION[kind]).join(', '),
  metadata: 'Metadata',
  outcome: (value: NonNullable<FeedbackReport['outcome']>) => OUTCOME[value],
  category: (value: NonNullable<FeedbackReport['category']>) => CATEGORY[value],
  surface: (value: NonNullable<FeedbackReport['surface']>) => SURFACE[value],
  provenanceLabel: (value: FeedbackProvenance) => PROVENANCE[value],
  routeLabel: (value: FeedbackReport['route']) => ROUTE[value],
} as const;
