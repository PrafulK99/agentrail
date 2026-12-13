export const journeySetupCopy = {
  addSource: 'Add source',
  sources: 'Connected sources',
  source: 'Source',
  observedSurfaces: 'Surfaces seen',
  noSurfaces: 'Not reported yet',
  lastEvent: 'Last event',
  eventHint:
    'When this source last sent a step. A quiet source may simply have had no visitors.',
  manage: 'Manage',
  manageLabel: (name: string) => `Manage ${name}`,
  manageDescription:
    'Review this source’s installation details and last observed activity.',
  installation: 'Installation instructions',
  installationHint:
    'Create a source, install it on your site, then confirm its first event arrives.',
  confirmEvent:
    'Visit a page or send a request through your installed source, then refresh this list to confirm its first event.',
  refreshSources: 'Refresh sources',
  refreshingSources: 'Refreshing…',
  privateKeyHint:
    'This source’s secret was shown once when it was created. Use your saved secret with the installation instructions below. If it is lost, revoke this source and create another.',
  capturePayloads: 'Capture payloads',
  capturePayloadsHint:
    'Keeps the request and result content your SDK sends when its capturePayloads option is on. Kept one year. Turning it off stops new captures.',
  advanced: 'Advanced · privacy',
  stepsLabel: 'Tracking setup steps',
  steps: ['Add source', 'Install', 'Confirm first event'],
} as const;
