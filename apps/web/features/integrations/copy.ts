import type { IntegrationProvider } from '@agentrail/contracts';

export const integrationsCopy = {
  title: 'Integrations',
  description:
    'The services this workspace uses. Only Admins can manage connections.',
  groups: {
    codeHosts: {
      title: 'Code hosts',
      hint: 'Where Agentrail reads your repositories and opens pull requests.',
    },
    notifications: {
      title: 'Notifications',
      hint: 'Get told when something needs you.',
    },
    issueTrackers: {
      title: 'Issue trackers',
      hint: 'Turn a recommendation into a ticket in one click.',
    },
  },
  vendors: {
    slack: 'Slack',
    linear: 'Linear',
    github: 'GitHub',
  } satisfies Record<IntegrationProvider, string>,
  vendorHints: {
    slack:
      'Post journey alerts: where agents stop in your known jobs, and outside them.',
    linear: 'Create Linear issues from recommendations.',
    github:
      'Connect a GitHub account so Agentrail can read repositories and open pull requests.',
  } satisfies Record<IntegrationProvider, string>,
  alertChannel: {
    title: 'Alerts channel',
    hint: 'First alerts and the daily summary go to this public channel. Clear it to stop Slack messages. Admins only.',
    choose: 'Choose a channel',
    none: 'No channel',
    channel: (name: string) => `#${name}`,
    save: 'Save',
    saving: 'Saving…',
    clear: 'Clear',
    clearing: 'Clearing…',
    loading: 'Loading Slack channels…',
    loadFailed: 'Slack channels could not be loaded.',
    refreshFailed:
      'Slack channels could not be refreshed. Showing what was last loaded.',
    saved: (name: string) => `Alerts go to #${name}`,
    cleared: 'Slack alerts are off',
  },
  loading: 'Loading integrations…',
  loadFailed: 'Integrations could not be loaded.',
  refreshFailed:
    'Integrations could not be refreshed. Showing what was last loaded.',
  notAvailable: 'Not available in this environment',
  notConnected: 'Not connected',
  connect: 'Connect',
  manage: 'Manage',
  connectVendor: (vendor: string) => `Connect ${vendor}`,
  opening: 'Opening…',
  connected: 'Connected',
  paused: (vendor: string) => `Paused in ${vendor}`,
  disconnect: 'Disconnect',
  disconnectAccount: (account: string) => `Disconnect ${account}`,
  disconnecting: 'Disconnecting…',
  cancel: 'Cancel',
  disconnectTitle: (account: string) => `Disconnect ${account}?`,
  disconnectDescription: (vendor: string) =>
    `Agentrail's app is removed from this ${vendor} account and can no longer act there.`,
  disconnected: (account: string) => `${account} disconnected`,
  reconnectedMeanwhile: (account: string) =>
    `${account} was connected again by another Admin while it was being removed, so it stays connected.`,
  finishing: (vendor: string) => `Finishing connecting ${vendor}…`,
  callbackConnected: (vendor: string) => `${vendor} connected`,
  awaitingOwnerTitle: 'A GitHub organization owner must approve',
  awaitingOwnerDescription:
    'GitHub sent your installation to an owner of the GitHub organization. Once they approve it, connect GitHub again.',
  linkIncomplete: (vendor: string) =>
    `The link back from ${vendor} was incomplete, so nothing was connected. Connect again.`,
} as const;
