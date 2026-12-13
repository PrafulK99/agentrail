import type {
  SdkSetupContractKind,
  SdkSetupDiscoveryFailure,
  SdkSetupDiscoveryStatus,
  SdkSetupHostsFrom,
  SdkSetupServiceKind,
} from '@agentrail/contracts';

const count = (value: number) => value.toLocaleString();

export const sdkSetupCopy = {
  title: 'Set up the SDK',
  description:
    'Choose your repositories. Agentrail finds the services in each, works out how they must agree and in which order they ship, and you review it before any pull request opens.',
  loading: 'Loading SDK setup',
  // Only for a check that got no answer; a refusal is shown in the API's words.
  availabilityFailed:
    "Couldn't check whether SDK setup is available. Try again.",
  memberNotice:
    'An Admin sets up the SDK. Ask an Admin of this organization to open this page.',
  github: {
    title: 'GitHub',
    loading: 'Reading what GitHub lets Agentrail do',
    loadFailed: "Couldn't read what GitHub lets Agentrail do. Try again.",
    notConnected:
      'Connect GitHub so Agentrail can read the repositories you choose.',
    connect: 'Connect GitHub',
    connecting: 'Opening GitHub…',
    removed:
      "Agentrail's app was removed from this GitHub account. Connect GitHub again in Integrations.",
    openIntegrations: 'Open Integrations',
    paused:
      'This GitHub connection is paused in Agentrail or suspended on GitHub, so nothing new starts. Resume it, then come back.',
    cloud:
      'Agentrail may read code and open pull requests in this GitHub account.',
    readOnlyTitle: 'Agentrail may only read code here',
    readOnly:
      'Pull requests from Agentrail need write access to code and pull requests. You can still choose repositories and review them, then run the setup on your own computer with the Local Runner.',
    approve: 'Approve write access on GitHub',
    noReadCode:
      "Agentrail's GitHub app may not read code in this account, so it cannot find services. An owner of the account approves its permissions on GitHub.",
    approveRead: 'Approve permissions on GitHub',
    noDeployments:
      "Hosts come from the Brand Vault only: Agentrail may not read this account's GitHub deployments.",
  },
  repositories: {
    title: 'Repositories',
    description:
      'Likely ones are ticked, with the reason. Agentrail reads only file names and manifests to find services: no clone, and no AI model.',
    loading: 'Loading repositories',
    loadFailed: "Couldn't list your repositories. Try again.",
    search: 'Search repositories',
    empty: "Agentrail's GitHub app can't see any repositories yet.",
    noMatch: 'No repository matches your search.',
    private: 'Private',
    choose: (fullName: string) => `Choose ${fullName}`,
    // Shown while nothing is in the plan: the suggested ticks are only a
    // proposal until the Admin sends them.
    start: (repositories: number) =>
      repositories === 1
        ? 'Find services in 1 repository'
        : `Find services in ${count(repositories)} repositories`,
    starting: 'Adding repositories…',
    notAdded: (fullName: string) => `Not added: ${fullName}`,
    notRemoved: (fullName: string) => `Not removed: ${fullName}`,
  },
  review: {
    title: 'Review',
    description:
      'What each service gets, how the services must agree, and the order their repositories merge and deploy in.',
    planLoadFailed: "Couldn't read the setup plan. Try again.",
    scan: 'Scan again',
    scanning: 'Scanning…',
    scanRepository: (fullName: string) => `Scan ${fullName} again`,
    noServices: 'No services found.',
    notCovered: (paths: readonly string[]) =>
      `Not covered: Agentrail has no SDK for ${paths.join(', ')}.`,
    has: (sdk: string, range: string) => `Has ${sdk} ${range}`,
    gets: (sdk: string, version: string) => `Gets ${sdk} ${version}`,
    guide: 'Install guide',
    guideOnly:
      'Agentrail opens no pull request for this service yet. Follow its install guide.',
    // A Next.js app's browser, edge and server share one name and folder, so
    // the kind and folder tell their ticks apart.
    selectService: (name: string, kind: string, appPath: string) =>
      appPath === '.'
        ? `Set up ${name}, ${kind}`
        : `Set up ${name}, ${kind} in ${appPath}`,
    manifest: (path: string) => `Found from ${path}`,
    serviceName: 'Service name',
    hosts: 'Hosts',
    origins: 'Origins it calls',
    hostsHint: 'Separate hosts with commas.',
    proposedOrigins: (hosts: readonly string[]) =>
      `Proposed: ${hosts.join(', ')}`,
    noHosts: 'No hosts yet',
    save: 'Save',
    saving: 'Saving…',
    nameRequired: 'Name the service.',
    nameTooLong: 'A service name is at most 255 characters.',
    hostsInvalid:
      'Enter host names such as app.example.com, separated by commas.',
    tooManyHosts: (most: number) =>
      `A service has at most ${count(most)} hosts.`,
    source: 'Journey source',
    chooseSource: 'Choose a source',
    noSource: (kind: string) =>
      `No ${kind} source yet. Create one in Settings · Journeys, then choose it here.`,
    createSource: 'Open Settings · Journeys',
    noSourceNeeded: 'A command-line tool sends through no source.',
    contracts: 'How the services must agree',
    noContracts: 'Nothing for these services to agree on.',
    mergeOrder: 'Merge and deploy order',
    cycle:
      'These repositories depend on each other both ways, so there is no single order. Merge and deploy in these steps:',
    step: (before: string, after: string) =>
      `Merge and deploy ${before} before ${after}.`,
    deployNotes: 'Deploy notes',
    deployNote: (repository: string, before: string, after: string) =>
      `In ${repository}, deploy ${before} before ${after}.`,
    warnings: 'Left for a person',
  },
} as const;

export const discoveryStatusCopy: Record<SdkSetupDiscoveryStatus, string> = {
  pending: 'Waiting to scan',
  running: 'Scanning',
  discovered: 'Scanned',
  failed: 'Scan failed',
};

// The product doc's words for each ending: what happened, and what to do.
export const discoveryFailureCopy: Record<SdkSetupDiscoveryFailure, string> = {
  repository_gone:
    "Agentrail's GitHub app can no longer see this repository. Give the app access to it on GitHub, then scan again.",
  github_refused:
    "GitHub refused to let Agentrail read this repository. Check the app's permissions and the organization's access policies on GitHub, then scan again.",
  github_unavailable:
    'GitHub did not answer. The services found before are kept. Scan again.',
  repository_too_large:
    'This repository is too large to scan in one go, or holds more than 64 services. The services found before are kept.',
  repository_empty:
    'The default branch has no commits yet. Scan again once something is pushed.',
  could_not_finish:
    'Agentrail could not finish scanning. The services found before are kept. Scan again.',
};

export const serviceKindCopy: Record<SdkSetupServiceKind, string> = {
  edge: 'Edge',
  browser: 'Browser site',
  server: 'Server',
  cli: 'Command-line tool',
};

// The source kind a service sends through, as a person names it.
export const sourceKindCopy = {
  edge: 'edge',
  browser: 'browser',
  node: 'server',
} as const;

export const hostsFromCopy: Record<SdkSetupHostsFrom, string> = {
  github_deployment: 'From GitHub deployments',
  brand_vault: 'From the Brand Vault',
  admin: 'Set by you',
};

export const contractKindCopy: Record<SdkSetupContractKind, string> = {
  trace_header: 'Trace header',
  signed_handoff: 'Signed handoff',
  session_cookie: 'Session cookie',
  cli_mark: 'Command-line mark',
};
