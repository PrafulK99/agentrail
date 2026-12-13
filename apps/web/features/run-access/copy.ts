import type { AccessReadResponse, BrandEntityKind } from '@agentrail/contracts';

type Reason = NonNullable<AccessReadResponse['reason']>;

/**
 * Why getting in was refused, in one line per reason (access LLD 8.2). A
 * product limiting sign-ins is not an ask: nothing the customer can do, and
 * the read says still trying until the product's time.
 */
const reasonLines: Record<Reason, ((product: string) => string) | null> = {
  captcha: (product) => `${product} checks that new accounts are human.`,
  network_blocked: (product) => `${product} blocked sign-up from our network.`,
  phone: (product) =>
    `${product} asks for a phone number to create an account.`,
  card: (product) => `${product} asks for a payment card to create an account.`,
  invite_or_waitlist: (product) => `${product} gives accounts by invitation.`,
  work_email: (product) => `${product} did not accept our email address.`,
  plus_rejected: (product) => `${product} did not accept our email address.`,
  mail_domain_rejected: (product) =>
    `${product} did not accept our email address.`,
  sso_only: (product) =>
    `${product} signs in only through Google, GitHub or SSO.`,
  sales_only: (product) => `${product} has no self-serve sign-up.`,
  no_sign_up: (product) => `${product} has no self-serve sign-up.`,
  mail_not_arrived: (product) =>
    `${product}'s confirmation email never reached us.`,
  rate_limited: null,
  wrong_login: () => 'The login you shared was not accepted.',
  second_factor: () =>
    'The login you shared asks for a second factor. Use an account without one.',
  email_code_required: () =>
    'The login you shared asks for a code emailed to its address. Use an account without email-code verification, or create one with our workspace address.',
  account_gone: (product) => `Our test account on ${product} was closed.`,
  other: (product) => `We couldn't create an account on ${product}.`,
};

/** The reason's line, or null where the reason is never an ask. */
export function reasonLine(reason: Reason, product: string) {
  return reasonLines[reason]?.(product) ?? null;
}

export const signUpAskCopy = {
  // One title, true whether our own sign-up or a shared login was refused:
  // the access read does not say which.
  title: (product: string) => `We couldn't get into ${product}`,
  shareLogin: (product: string) =>
    `Share a test login and our agents will use it to learn what ${product} can do.`,
  shareLoginLater:
    "You can share a test login on the Access page once your product's surfaces are known.",
  invite: (product: string) =>
    `Or invite our address to ${product}, then tell us:`,
  addLogin: 'Add a login',
  surfaceGone:
    'The surface our agent was refused on is no longer in your Brand Vault. Add a login for its current surfaces on the Access page.',
  inviteSent: "I've sent the invite",
  notNow: 'Not now',
  close: 'Close',
  checking: 'Checking that we can sign in…',
  signedIn: (product: string) =>
    `We're in. Workflows for ${product} will follow.`,
  copyAddress: {
    idle: 'Copy address',
    copied: 'Address copied',
    failed: 'Could not copy the address',
  },
  copyWord: 'Copy',
} as const;

export const runAccessCopy = {
  title: 'Access',
  stateSignedIn: 'Signed in.',
  stateSignedInDetail: (product: string) =>
    `Our agent has its own account on ${product}.`,
  stateRefused: 'Could not sign in.',
  stateStillTrying: 'Still trying.',
  stateCouldNotCheck:
    "We couldn't check access because of an error on our side.",
  tryAgain: 'Try again',
  shareBelow: 'Share a login below.',
  shareLater:
    "You can share a test login here once your product's surfaces are known.",
  shareOrInvite: (product: string) =>
    `Share a login below, or invite this address to ${product}:`,
  inviteOnly: (product: string) => `Or invite this address to ${product}:`,
  copyAddress: 'Copy address',
  inviteSent: "I've sent the invite",
  madeByAgentrail: 'Made by Agentrail',
  permission:
    'Only an organization Admin can view or manage test credentials. Ask an Admin to add access for this workspace.',
  loading: 'Loading test credentials and product surfaces.',
  retry: 'Retry',
  loadMore: 'Load more',
  loadingMore: 'Loading…',
  empty: 'No API, web-app or MCP server surfaces yet',
  emptyDescription:
    'Add an API, web-app or MCP server surface in Brand Vault before setting up test access.',
  surface: 'Surface',
  unnamedSurface: (kind: BrandEntityKind) =>
    kind === 'api'
      ? 'API'
      : kind === 'web_app'
        ? 'Web app'
        : kind === 'mcp_server'
          ? 'MCP server'
          : kind.replaceAll('_', ' '),
  kind: 'Login type',
  status: 'Status',
  saved: 'Saved',
  hostNotSet: 'Address not set',
  reviewSurface: 'Review surface in Brand Vault',
  missingHostHint:
    'This surface has no address. Review its details in Brand Vault before choosing a login.',
  unsupportedKind: 'Not supported for runs',
  noAccount: '—',
  noAddress: 'No address',
  addresslessMcpServers: (count: number) => `${String(count)} MCP servers`,
  setAddressFirst: 'Set the address first',
  doesNotMatch: 'Doesn’t match',
  brandVault: 'Brand Vault',
  addApiKey: 'Add API key',
  editApiKey: 'Edit',
  removeApiKey: (name: string) => `Remove ${name}`,
  removeApiKeyDescription: 'Future runs will no longer receive this saved key.',
  confirmRemoveApiKey: 'Remove API key',
  removedApiKey: (name: string) => `Removed ${name}.`,
  account: 'Account',
  actions: 'Actions',
  noCredential: 'No login',
  apiKey: 'API key',
  login: 'Login and password',
  loginOrKey: 'Login or API key',
  chooseKind: 'Login type',
  mcpSignInHint:
    "The plugin submission check signs in to this MCP server with this account, through the server's own sign-in page. Use the server's address as the sign-in URL, and an account without two-factor sign-in.",
  add: 'Add access',
  replace: 'Replace',
  manage: 'Manage access',
  unsupported:
    'Runs do not use stored credentials for this type of target. You can remove the existing credential here.',
  mismatched:
    'The stored credential does not match this surface. Replace it with the kind shown below, or remove it.',
  remove: 'Remove access',
  save: 'Save access',
  saving: 'Saving…',
  removing: 'Removing…',
  cancel: 'Cancel',
  password: 'Password',
  secret: 'API key',
  signInUrl: 'Sign-in URL',
  loginLabel: 'Login',
  formDescription:
    'Saving replaces any credential for this surface. The secret is hidden after saving.',
  uncertain:
    'The write has no confirmed answer. The credential list has been refreshed, but it cannot confirm which secret was saved. Further writes to this surface are paused for this session. Do not repeat the write without checking its outcome.',
  confirmRemove: 'Remove this test credential?',
  confirmDescription:
    'New runs stop getting this login. Runs that already have it keep it until they end.',
} as const;
