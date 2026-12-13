export const connectCopy = {
  pageTitle: 'Connect an app',
  title: (app: string | null) => (app ? `Connect ${app}` : 'Connect an app'),
  description:
    'It acts as you in the organization you choose, as far as your role allows.',
  access: 'Access',
  accessLevels: { full: 'Full access', read_only: 'Read-only' },
  accessHints: {
    full: 'It can read and change workspace content.',
    read_only: 'It can only read. Nothing it does changes your workspace.',
  },
  returnsTo: 'Returns to',
  code: 'Code',
  codeHint: 'Check that this is the code your terminal shows.',
  cliSwitch:
    'The Agentrail CLI can switch to your other organizations later without asking again.',
  organization: 'Organization',
  agentAccessOff: 'Agent access is off for this organization.',
  everyAccessOff:
    'Agent access is off in each of your organizations. Ask an Admin to turn it back on.',
  noOrganizationTitle: 'Set up an organization first',
  noOrganizationDescription:
    'An app connects to one of your organizations, and you have none yet. Set one up, and you come back here to finish.',
  setUp: 'Set up an organization',
  connect: 'Connect',
  connecting: 'Connecting…',
  deny: 'Don’t connect',
  denying: 'Cancelling…',
  signedIn: 'Signed in as',
  changeAccount: 'Use another account',
  signInDescription:
    'An app asked to use Agentrail for you. Sign in, or create an account, to choose where it works.',
  incompleteTitle: 'This link is incomplete',
  incompleteDescription: 'Start again from your app.',
  loading: 'Loading what the app asked for…',
  failed: 'What the app asked for could not load.',
} as const;
